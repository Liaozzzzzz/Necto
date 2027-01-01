import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { createInvitation, generateIdentity } from '@necto/core-ts';
import { DevicesPage } from '@/pages/devices';
import { ServerSection } from '@/pages/settings/ServerSettings';
import { nectoNative } from '@/services/native';
import type { RuntimeSnapshot } from '@/services/runtime';
import { ToastProvider, TooltipProvider } from '@/components';
import { PairingPromptsProvider } from '@/pairing-prompts';
import { visibleText } from '../test-utils/visibility';

jest.setTimeout(20_000);

const mockScanLanDevices = jest.fn();
const mockPairLanDiscovered = jest.fn();
const mockCreateLocalPairingInvitation = jest.fn();
const mockPair = jest.fn();
const mockScanQrCode = jest.fn(async (): Promise<string | null> => null);

jest.mock('@/services/app-runtime', () => ({
  mobileRuntime: {
    scanLanDevices: (...args: unknown[]) => mockScanLanDevices(...args),
    createPairingInvitation: jest.fn(),
    createLocalPairingInvitation: (...args: unknown[]) => mockCreateLocalPairingInvitation(...args),
    cancelPairingInvitation: jest.fn(),
    reconnectNow: jest.fn(async () => undefined),
    pairLanDiscovered: (...args: unknown[]) => mockPairLanDiscovered(...args),
    inviteLanDiscovered: jest.fn(async () => undefined),
    pair: (...args: unknown[]) => mockPair(...args),
  },
}));

jest.mock('@/services/native', () => ({
  nectoNative: {
    discoverLanDevices: jest.fn(async () => []),
    encodeQr: jest.fn(async () => ''),
    scanQrCode: () => mockScanQrCode(),
  },
}));

const PEER_ID = Uint8Array.from({ length: 16 }, (_, index) => index + 1);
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
    devices: [
      {
        deviceId: PEER_ID,
        name: '书房电脑',
        online: false,
        platform: 1,
        capabilities: 1,
      },
    ],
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
  return Array.from(PEER_ID, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function localPairingURI(): string {
  const { invitation, token } = createInvitation({
    identity: generateIdentity(),
    groupId: new Uint8Array(16).fill(7),
    keyEntries: [{ epoch: 1, key: new Uint8Array(32).fill(3) }],
    epoch: 1,
    nowMs: Date.now() - 1000,
    ttlMs: 300_000,
  });
  return invitation.uri(token, {});
}

function serverPairingURI(): string {
  const hub = generateIdentity();
  const { invitation, token } = createInvitation({
    identity: generateIdentity(),
    groupId: new Uint8Array(16).fill(8),
    keyEntries: [{ epoch: 1, key: new Uint8Array(32).fill(4) }],
    epoch: 1,
    nowMs: Date.now() - 1000,
    ttlMs: 300_000,
  });
  return invitation.uri(token, {
    hubUrl: 'ws://nas.example:8080/ws/v1',
    hubDeviceId: hub.deviceId,
    hubEd25519Public: hub.ed25519Public,
  });
}

async function render(overrides: Partial<RuntimeSnapshot> = {}) {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    const snap = snapshot(overrides);
    renderer = ReactTestRenderer.create(
      <PairingPromptsProvider snapshot={snap}>
        <TooltipProvider>
          <DevicesPage snapshot={snap} />
        </TooltipProvider>
      </PairingPromptsProvider>,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  if (!renderer) throw new Error('renderer was not created');
  return renderer;
}

async function renderServer(overrides: Partial<RuntimeSnapshot> = {}) {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    const snap = snapshot(overrides);
    renderer = ReactTestRenderer.create(
      <PairingPromptsProvider snapshot={snap}>
        <TooltipProvider>
          <ServerSection snapshot={snap} onBack={() => undefined} />
        </TooltipProvider>
      </PairingPromptsProvider>,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  if (!renderer) throw new Error('renderer was not created');
  return renderer;
}

async function rescan(renderer: ReactTestRenderer.ReactTestRenderer) {
  const button = renderer.root.findAll(
    (node) =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === '重新扫描' &&
      typeof node.props.onPress === 'function',
  )[0];
  expect(button).toBeTruthy();
  await act(async () => {
    button.props.onPress();
    await new Promise((resolve) => setTimeout(resolve, 0));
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
  expect(text).toContain('尚未配对');
  expect(text).toContain('已通过服务器接入');
  expect(text).not.toContain('服务器设备管理');
  expect(text).not.toContain('新电脑');

  await act(async () => {
    renderer.unmount();
  });
});

test('a local-only device shows the server empty state instead of a separate access page', async () => {
  mockScanLanDevices.mockResolvedValue([]);
  const renderer = await render({ localOnly: true, phase: 'offline' });

  expect(visibleText(renderer)).toContain('尚未接入');
  expect(visibleText(renderer)).toContain(
    '接入服务器设备网络后，不在同一网络的设备也能加密同步。请在下方使用配对码接入。',
  );
  expect(visibleText(renderer)).toContain('加入服务器设备网络');
  expect(
    renderer.root.findAll(
      (node) =>
        node.props.accessibilityRole === 'button' &&
        node.props.accessibilityLabel === '服务器设置' &&
        typeof node.props.onPress === 'function',
    ),
  ).toHaveLength(0);

  await act(async () => {
    renderer.unmount();
  });
});

test('the LAN panel distinguishes an empty scan and can be scanned again', async () => {
  mockScanLanDevices.mockResolvedValue([]);
  const renderer = await render();
  expect(visibleText(renderer)).toContain('没有发现局域网设备');

  mockScanLanDevices.mockResolvedValue([
    {
      deviceId: LAN_ONLY_ID,
      host: '192.168.1.31',
      port: 51000,
      address: '192.168.1.31:51000',
    },
  ]);
  await rescan(renderer);
  expect(mockScanLanDevices).toHaveBeenCalledTimes(2);
  expect(visibleText(renderer)).toContain('附近设备');

  await act(async () => {
    renderer.unmount();
  });
});

test('device rows label shared-group and local-group membership', async () => {
  mockScanLanDevices.mockResolvedValue([]);
  const renderer = await render({
    deviceConnections: { [peerHex()]: { shared: true, local: true } },
  });
  expect(visibleText(renderer)).toContain('连接来源：局域网 · 服务器');
  await act(async () => {
    renderer.unmount();
  });
});

test('device rows show how the device is currently connected', async () => {
  mockScanLanDevices.mockResolvedValue([]);
  const devices = snapshot().devices.map((device) => ({ ...device, online: true }));
  const renderer = await render({
    devices,
    deviceLinks: { [peerHex()]: { server: true, local: false } },
  });
  expect(visibleText(renderer)).toContain('当前连接：服务器');
  await act(async () => {
    renderer.unmount();
  });
});

test('a discovered device starts local-group pairing and shows the SAS dialog', async () => {
  jest.clearAllMocks();
  mockScanLanDevices.mockResolvedValue([
    {
      deviceId: LAN_ONLY_ID,
      host: '192.168.1.31',
      port: 51000,
      address: '192.168.1.31:51000',
      name: 'Pixel 9',
    },
  ]);
  mockPairLanDiscovered.mockImplementation(
    async (
      _id: string,
      confirmSAS: (sas: string, peer: { deviceId: Uint8Array; name?: string }) => Promise<boolean>,
    ) => {
      await confirmSAS('123456', {
        deviceId: new Uint8Array(16).fill(9),
        name: 'Pixel 9',
      });
    },
  );
  const renderer = await render();
  const pairButton = renderer.root.findAll(
    (node) =>
      node.props.accessibilityRole === 'button' &&
      typeof node.props.accessibilityLabel === 'string' &&
      node.props.accessibilityLabel.startsWith('与附近设备 ') &&
      typeof node.props.onPress === 'function',
  )[0];
  expect(pairButton).toBeTruthy();
  await act(async () => {
    pairButton.props.onPress();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(mockPairLanDiscovered).toHaveBeenCalledWith(LAN_ONLY_ID, expect.any(Function));
  expect(visibleText(renderer)).toContain('123456');
  await act(async () => {
    renderer.unmount();
  });
});

test('current device generates a local QR that another device can scan', async () => {
  const localUri = localPairingURI();
  mockCreateLocalPairingInvitation.mockResolvedValueOnce({
    uri: localUri,
    expiresAtMs: Date.now() + 300_000,
  });
  (nectoNative!.encodeQr as jest.Mock).mockResolvedValueOnce('Zm9v');
  const renderer = await render();
  const generate = renderer.root.findAll(
    (node) => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === '本机二维码',
  )[0];
  expect(generate).toBeTruthy();
  expect(generate.findAll((node) => (node.type as unknown) === 'Text')).toHaveLength(0);
  expect(
    renderer.root.findAll((node) => node.props.accessibilityLabel === '本机状态：本机运行中，本机已就绪，无需联网'),
  ).not.toHaveLength(0);

  await act(async () => {
    generate.props.onPress();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(mockCreateLocalPairingInvitation).toHaveBeenCalledTimes(1);
  expect(visibleText(renderer)).toContain('等待另一台设备扫码…');
  const qr = renderer.root.find((node) => node.props.accessibilityLabel === '本机配对二维码' && node.props.source);
  expect(qr.props.source).toEqual({ uri: 'data:image/png;base64,Zm9v' });
  await act(async () => {
    renderer.unmount();
  });
});

test('the device-page scan icon is icon-only and routes a local QR through LAN pairing', async () => {
  mockScanQrCode.mockReset();
  mockPair.mockReset();
  mockPair.mockResolvedValueOnce(undefined);
  const localUri = localPairingURI();
  mockScanQrCode.mockResolvedValueOnce(localUri);
  const renderer = await render();
  const scan = renderer.root.findAll(
    (node) =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === '扫码' &&
      typeof node.props.onPress === 'function',
  )[0];
  expect(scan).toBeTruthy();
  expect(scan.findAll((node) => (node.type as unknown) === 'Text')).toHaveLength(0);

  await act(async () => {
    scan.props.onPress();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(mockPair).toHaveBeenCalledWith(localUri, expect.any(Function), {
    allowLocalGroup: true,
  });
  await act(async () => {
    renderer.unmount();
  });
});

test('the device-page scan rejects server pairing codes and points to the server section', async () => {
  mockScanQrCode.mockReset();
  mockPair.mockReset();
  const serverUri = serverPairingURI();
  mockScanQrCode.mockResolvedValueOnce(serverUri);
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <ToastProvider>
        <PairingPromptsProvider snapshot={snapshot()}>
          <TooltipProvider>
            <DevicesPage snapshot={snapshot()} />
          </TooltipProvider>
        </PairingPromptsProvider>
      </ToastProvider>,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  if (!renderer) throw new Error('renderer was not created');
  const scan = renderer.root.findAll(
    (node) =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === '扫码' &&
      typeof node.props.onPress === 'function',
  )[0];

  await act(async () => {
    scan.props.onPress();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(mockPair).not.toHaveBeenCalled();
  expect(JSON.stringify(renderer.toJSON())).toContain('服务器配对码请到本页“服务器连接”中使用。');
  await act(async () => {
    renderer?.unmount();
  });
});

test('the devices page hosts the server connection entry below the LAN panel', async () => {
  mockScanLanDevices.mockResolvedValue([]);
  const renderer = await render();
  const text = JSON.stringify(renderer.toJSON());
  const current = text.indexOf('本机运行中');
  const peers = text.indexOf('设备列表');
  const nearby = text.indexOf('附近设备');
  const server = text.indexOf('服务器连接');
  expect(current).toBeGreaterThanOrEqual(0);
  expect(peers).toBeGreaterThan(current);
  expect(nearby).toBeGreaterThan(peers);
  expect(server).toBeGreaterThan(nearby);
  expect(visibleText(renderer)).toContain('已连接');
  const serverButton = renderer.root.findAll(
    (node) =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === '服务器设置' &&
      typeof node.props.onPress === 'function',
  )[0];
  expect(serverButton).toBeTruthy();
  expect(text).not.toContain('服务器设备管理');
  await act(async () => {
    renderer.unmount();
  });
});

test('server settings manage invites and only connect while online', async () => {
  const onlineRenderer = await renderServer({ phase: 'online' });
  expect(visibleText(onlineRenderer)).toContain('服务器设备管理');
  await act(async () => {
    onlineRenderer.unmount();
  });

  const offlineRenderer = await renderServer({ phase: 'offline' });
  expect(visibleText(offlineRenderer)).toContain('需要连接服务器才能生成服务器邀请。本机使用不受影响。');
  const generate = offlineRenderer.root.findAll(
    (node) => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === '生成配对码',
  )[0];
  expect(generate.props.accessibilityState.disabled).toBe(true);
  await act(async () => {
    offlineRenderer.unmount();
  });
});

test('the device page joins a server device network from the pairing dialog', async () => {
  mockPair.mockReset();
  mockPair.mockResolvedValueOnce(undefined);
  const serverUri = serverPairingURI();
  mockScanLanDevices.mockResolvedValue([]);
  const renderer = await render({ paired: false, phase: 'unpaired' });

  const open = renderer.root.findAll(
    (node) =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === '加入服务器设备网络' &&
      typeof node.props.onPress === 'function',
  )[0];
  expect(open).toBeTruthy();
  await act(async () => {
    open.props.onPress();
  });

  const input = renderer.root.findAll(
    (node) => node.props.accessibilityLabel === '服务器配对码' && typeof node.props.onChangeText === 'function',
  )[0];
  expect(input).toBeTruthy();
  await act(async () => {
    input.props.onChangeText(serverUri);
  });

  const connect = renderer.root.findAll(
    (node) =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === '接入服务器设备网络' &&
      typeof node.props.onPress === 'function',
  )[0];
  expect(connect).toBeTruthy();
  await act(async () => {
    connect.props.onPress();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(mockPair).toHaveBeenCalledWith(serverUri, expect.any(Function));
  await act(async () => {
    renderer.unmount();
  });
});

test('device page omits the old info-button explanations', async () => {
  mockScanLanDevices.mockResolvedValue([]);
  const renderer = await render();
  const helpButtons = renderer.root.findAll(
    (node) =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === '更多说明' &&
      typeof node.props.onPress === 'function',
  );
  expect(helpButtons).toHaveLength(0);
  expect(visibleText(renderer)).not.toContain('设备行显示连接来源是局域网配对还是服务器远程');
  await act(async () => {
    renderer.unmount();
  });
});
