import React from 'react';
import ReactTestRenderer, {act} from 'react-test-renderer';
import {DevicesPage} from '@/pages/devices';
import type {RuntimeSnapshot} from '@/services/runtime';
import {visibleText} from '../test-utils/visibility';

jest.setTimeout(20_000);

const mockScanLanDevices = jest.fn();
const mockConnectLocalGroupToServer = jest.fn(async (..._args: unknown[]) => undefined);

jest.mock('@/services/app-runtime', () => ({
  mobileRuntime: {
    scanLanDevices: (...args: unknown[]) => mockScanLanDevices(...args),
    connectLocalGroupToServer: (...args: unknown[]) =>
      mockConnectLocalGroupToServer(...args),
    createPairingInvitation: jest.fn(),
    cancelPairingInvitation: jest.fn(),
    reconnectNow: jest.fn(async () => undefined),
  },
}));

jest.mock('@/services/native', () => ({
  nectoNative: {
    discoverLanDevices: jest.fn(async () => []),
    encodeQr: jest.fn(async () => ''),
  },
}));

const PEER_ID = Uint8Array.from({length: 16}, (_, index) => index + 1);
const LAN_ONLY_ID = 'c'.repeat(32);

function snapshot(overrides: Partial<RuntimeSnapshot> = {}): RuntimeSnapshot {
  return {
    phase: 'online',
    paired: true,
    revoked: false,
    transport: 'quic',
    error: null,
    deviceId: 'a'.repeat(32),
    model: 'Test phone',
    deviceName: 'Android · Test phone',
    devices: [{
      deviceId: PEER_ID,
      name: '书房电脑',
      online: false,
      platform: 1,
      capabilities: 1,
    }],
    history: [],
    batteryIgnored: false,
    notificationListenerEnabled: true,
    pairingInviteExpiresAtMs: null,
    pairingSas: null,
    pairingCandidateId: null,
    pairingOutcome: null,
    ...overrides,
  };
}

function peerHex(): string {
  return Array.from(PEER_ID, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function render(overrides: Partial<RuntimeSnapshot> = {}) {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(<DevicesPage snapshot={snapshot(overrides)} />);
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  if (!renderer) throw new Error('renderer was not created');
  return renderer;
}

async function rescan(renderer: ReactTestRenderer.ReactTestRenderer) {
  const button = renderer.root.findAll(
    node =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === '重新扫描' &&
      typeof node.props.onPress === 'function',
  )[0];
  expect(button).toBeTruthy();
  await act(async () => {
    button.props.onPress();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  jest.clearAllMocks();
});

test('the devices page lists LAN nodes and marks paired peers', async () => {
  mockScanLanDevices.mockResolvedValue([
    {
      deviceId: peerHex(),
      host: '192.168.1.20',
      port: 4433,
      address: '192.168.1.20:4433',
    },
    {
      deviceId: LAN_ONLY_ID,
      host: '192.168.1.31',
      port: 51000,
      address: '192.168.1.31:51000',
      name: 'Pixel 9',
    },
  ]);
  const renderer = await render();
  const text = visibleText(renderer);

  expect(mockScanLanDevices).toHaveBeenCalledWith(1800);
  expect(text).toContain('当前 Wi-Fi 的 Necto 设备');
  expect(text).toContain('书房电脑');
  expect(text).toContain('192.168.1.20:4433');
  expect(text).toContain('Pixel 9');
  expect(text).toContain('192.168.1.31:51000');
  expect(text).toContain('未加入当前设备网络');
  expect(text).toContain('局域网 · 192.168.1.20:4433');
  // Even though the passed snapshot still has the persisted offline flag,
  // the fresh LAN scan makes the paired peer show as online.
  expect(text).toContain('"在线"');
  expect(text).toContain('让新设备加入设备网络');
  expect(text).not.toContain('新电脑');

  await act(async () => {
    renderer.unmount();
  });
});

function pressButton(renderer: ReactTestRenderer.ReactTestRenderer, label: string) {
  const target = renderer.root.findAll(
    node =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === label &&
      typeof node.props.onPress === 'function',
  )[0];
  expect(target).toBeTruthy();
  return target;
}

test('a local-only device asks for server info before reconnecting', async () => {
  mockScanLanDevices.mockResolvedValue([]);
  mockConnectLocalGroupToServer.mockClear();
  const renderer = await render({localOnly: true, phase: 'offline'});

  await act(async () => {
    pressButton(renderer, '连接服务器').props.onPress();
  });
  expect(visibleText(renderer)).toContain('连接到服务器');
  expect(visibleText(renderer)).toContain('服务器地址');
  expect(visibleText(renderer)).toContain('一次性绑定令牌');

  const address = renderer.root.findAll(
    node =>
      node.props.accessibilityLabel === '服务器地址' &&
      typeof node.props.onChangeText === 'function',
  )[0];
  const token = renderer.root.findAll(
    node =>
      node.props.accessibilityLabel === '一次性绑定令牌' &&
      typeof node.props.onChangeText === 'function',
  )[0];
  expect(address).toBeTruthy();
  expect(token).toBeTruthy();
  await act(async () => {
    address.props.onChangeText(' http://192.168.1.10:8080 ');
    token.props.onChangeText(' one-time-token ');
  });
  await act(async () => {
    pressButton(renderer, '确认并连接').props.onPress();
    await new Promise(resolve => setTimeout(resolve, 0));
  });

  expect(mockConnectLocalGroupToServer).toHaveBeenCalledWith(
    'http://192.168.1.10:8080',
    'one-time-token',
  );
  expect(visibleText(renderer)).not.toContain('连接到服务器');

  await act(async () => {
    renderer.unmount();
  });
});

test('cancelling the server-info dialog closes it without connecting', async () => {
  mockScanLanDevices.mockResolvedValue([]);
  mockConnectLocalGroupToServer.mockClear();
  const renderer = await render({localOnly: true, phase: 'offline'});

  await act(async () => {
    pressButton(renderer, '连接服务器').props.onPress();
  });
  expect(visibleText(renderer)).toContain('连接到服务器');

  await act(async () => {
    pressButton(renderer, '取消').props.onPress();
  });
  expect(visibleText(renderer)).not.toContain('连接到服务器');
  expect(mockConnectLocalGroupToServer).not.toHaveBeenCalled();

  await act(async () => {
    renderer.unmount();
  });
});

test('the LAN panel distinguishes an empty scan and can be scanned again', async () => {
  mockScanLanDevices.mockResolvedValue([]);
  const renderer = await render();
  expect(visibleText(renderer)).toContain('没有发现局域网设备');

  mockScanLanDevices.mockResolvedValue([{
    deviceId: LAN_ONLY_ID,
    host: '192.168.1.31',
    port: 51000,
    address: '192.168.1.31:51000',
  }]);
  await rescan(renderer);
  expect(mockScanLanDevices).toHaveBeenCalledTimes(2);
  expect(visibleText(renderer)).toContain('未配对设备');

  await act(async () => {
    renderer.unmount();
  });
});
