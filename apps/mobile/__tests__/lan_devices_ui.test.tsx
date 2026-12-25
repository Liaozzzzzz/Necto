import React from 'react';
import ReactTestRenderer, {act} from 'react-test-renderer';
import {DevicesPage} from '@/pages/devices';
import type {RuntimeSnapshot} from '@/services/runtime';
import {visibleText} from '../test-utils/visibility';

jest.setTimeout(20_000);

const mockScanLanDevices = jest.fn();
const mockPairLanDiscovered = jest.fn();

jest.mock('@/services/app-runtime', () => ({
  mobileRuntime: {
    scanLanDevices: (...args: unknown[]) => mockScanLanDevices(...args),
    createPairingInvitation: jest.fn(),
    cancelPairingInvitation: jest.fn(),
    reconnectNow: jest.fn(async () => undefined),
    pairLanDiscovered: (...args: unknown[]) => mockPairLanDiscovered(...args),
    inviteLanDiscovered: jest.fn(async () => undefined),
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
  expect(text).toContain('附近设备');
  expect(text).toContain('书房电脑');
  expect(text).not.toContain('192.168.1.20:4433');
  expect(text).toContain('Pixel 9');
  expect(text).not.toContain('192.168.1.31:51000');
  expect(text).toContain('未配对 · ');
  // Even though the passed snapshot still has the persisted offline flag,
  // the fresh LAN scan makes the paired peer show as online.
  expect(text).toContain('"在线"');
  expect(text).toContain('服务器设备管理');
  expect(text).not.toContain('新电脑');

  await act(async () => {
    renderer.unmount();
  });
});

test('a local-only device joins through a pairing code instead of server adoption', async () => {
  mockScanLanDevices.mockResolvedValue([]);
  const renderer = await render({localOnly: true, phase: 'offline'});

  expect(visibleText(renderer)).toContain('连接服务器');
  expect(visibleText(renderer)).not.toContain('把局域网设备网络绑定到服务器');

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

test('device rows label shared-group and local-group membership', async () => {
  mockScanLanDevices.mockResolvedValue([]);
  const renderer = await render({
    deviceConnections: {[peerHex()]: {shared: true, local: true}},
  });
  expect(visibleText(renderer)).toContain('配对：局域网 · 服务器');
  await act(async () => {
    renderer.unmount();
  });
});

test('device rows show how the device is currently connected', async () => {
  mockScanLanDevices.mockResolvedValue([]);
  const devices = snapshot().devices.map(device => ({...device, online: true}));
  const renderer = await render({
    devices,
    deviceLinks: {[peerHex()]: {server: true, local: false}},
  });
  expect(visibleText(renderer)).toContain('当前连接：服务器');
  await act(async () => {
    renderer.unmount();
  });
});

test('a discovered device starts local-group pairing and shows the SAS dialog', async () => {
  jest.clearAllMocks();
  mockScanLanDevices.mockResolvedValue([{
    deviceId: LAN_ONLY_ID,
    host: '192.168.1.31',
    port: 51000,
    address: '192.168.1.31:51000',
    name: 'Pixel 9',
  }]);
  mockPairLanDiscovered.mockImplementation(async (
    _id: string,
    confirmSAS: (sas: string, peer: {deviceId: Uint8Array; name?: string}) => Promise<boolean>,
  ) => {
    await confirmSAS('123456', {deviceId: new Uint8Array(16).fill(9), name: 'Pixel 9'});
  });
  const renderer = await render();
  const pairButton = renderer.root.findAll(
    node =>
      node.props.accessibilityRole === 'button' &&
      typeof node.props.accessibilityLabel === 'string' &&
      node.props.accessibilityLabel.startsWith('与附近设备 ') &&
      typeof node.props.onPress === 'function',
  )[0];
  expect(pairButton).toBeTruthy();
  await act(async () => {
    pairButton.props.onPress();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(mockPairLanDiscovered).toHaveBeenCalledWith(LAN_ONLY_ID, expect.any(Function));
  expect(visibleText(renderer)).toContain('123456');
  await act(async () => {
    renderer.unmount();
  });
});

test('the device page puts current device, device list and nearby devices in order', async () => {
  mockScanLanDevices.mockResolvedValue([]);
  const renderer = await render();
  const text = JSON.stringify(renderer.toJSON());
  const current = text.indexOf('THIS DEVICE · 当前设备');
  const peers = text.indexOf('PEERS · 设备列表');
  const nearby = text.indexOf('NEARBY · 附近设备');
  expect(current).toBeGreaterThanOrEqual(0);
  expect(peers).toBeGreaterThan(current);
  expect(nearby).toBeGreaterThan(peers);
  // Server device management lives inside the device-list card.
  const server = text.indexOf('SERVER · 服务器设备管理');
  expect(server).toBeGreaterThan(peers);
  expect(server).toBeLessThan(nearby);
  await act(async () => {
    renderer.unmount();
  });
});

test('server device management requires a server group and an online connection', async () => {
  mockScanLanDevices.mockResolvedValue([]);
  const onlineRenderer = await render({phase: 'online'});
  expect(visibleText(onlineRenderer)).toContain('服务器设备管理');
  await act(async () => {
    onlineRenderer.unmount();
  });

  const offlineRenderer = await render({phase: 'offline'});
  expect(visibleText(offlineRenderer)).toContain('当前未连接服务器，连接后才能生成邀请配对码。');
  const generate = offlineRenderer.root.findAll(
    node =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === '生成配对码',
  )[0];
  expect(generate.props.accessibilityState.disabled).toBe(true);
  await act(async () => {
    offlineRenderer.unmount();
  });

  const localOnlyRenderer = await render({localOnly: true, phase: 'offline'});
  expect(visibleText(localOnlyRenderer)).toContain('连接服务器');
  expect(visibleText(localOnlyRenderer)).not.toContain('服务器设备管理');
  await act(async () => {
    localOnlyRenderer.unmount();
  });
});
