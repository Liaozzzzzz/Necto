import React from 'react';
import ReactTestRenderer, {act} from 'react-test-renderer';
import {encodePairingURI} from '@necto/core-ts';
import Layout from '@/Layout';
import {ServerSection} from '@/pages/settings/ServerSettings';
import OnboardingPage from '@/pages/onboarding';
import type {LanDeviceInfo, RuntimeSnapshot} from '@/services/runtime';

const mockCreatePairingInvitation = jest.fn(async () => ({
  uri: 'necto://pair?group=0123456789abcdef0123456789abcdef&t=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef&d=0123456789abcdef0123456789abcdef&e=1&x=123&exp=9999999999999',
  expiresAtMs: Date.now() + 300_000,
}));
const mockCancelPairingInvitation = jest.fn();
const mockScanLanDevices = jest.fn(
  async (..._args: unknown[]): Promise<LanDeviceInfo[]> => [],
);
const mockPair = jest.fn();
const mockPairLanDiscovered = jest.fn(async (..._args: unknown[]) => undefined);
const mockScanQrCode = jest.fn(async () => null as string | null);

jest.mock('@/services/app-runtime', () => ({
  mobileRuntime: {
    createPairingInvitation: () => mockCreatePairingInvitation(),
    cancelPairingInvitation: () => mockCancelPairingInvitation(),
    scanLanDevices: (...args: unknown[]) => mockScanLanDevices(...args),
    pair: (...args: unknown[]) => mockPair(...args),
    pairLanDiscovered: (...args: unknown[]) => mockPairLanDiscovered(...args),
    reconnectNow: jest.fn(async () => undefined),
  },
}));
jest.mock('@/services/native', () => ({
  nectoNative: {
    encodeQr: jest.fn(async () => ''),
    scanQrCode: () => mockScanQrCode(),
    discoverLanDevices: jest.fn(async () => []),
  },
}));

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
    devices: [],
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

function button(renderer: ReactTestRenderer.ReactTestRenderer, label: string) {
  return renderer.root.findAll(
    node =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === label &&
      typeof node.props.onPress === 'function',
  )[0];
}

async function flush(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0));
}

test('the phone inviter shows the SAS dialog, then closes the code and reports success', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <ServerSection snapshot={snapshot()} onBack={() => undefined} />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');

  await act(async () => {
    button(renderer!, '生成配对码').props.onPress();
    await flush();
  });
  expect(JSON.stringify(renderer.toJSON())).toContain('重新生成配对码');

  const candidateId = 'b'.repeat(32);
  const pending = snapshot({
    pairingSas: '123456',
    pairingCandidateId: candidateId,
    pairingCandidateName: '新手机',
    pairingInviteExpiresAtMs: Date.now() + 300_000,
  });
  await act(async () => {
    renderer!.update(
      <ServerSection snapshot={pending} onBack={() => undefined} />,
    );
  });
  expect(JSON.stringify(renderer.toJSON())).toContain('请核对新设备的验证码');
  expect(JSON.stringify(renderer.toJSON())).toContain('123456');
  expect(JSON.stringify(renderer.toJSON())).toContain('新手机');
  expect(JSON.stringify(renderer.toJSON())).toContain(
    '新设备「新手机」正在配对',
  );
  expect(JSON.stringify(renderer.toJSON())).toContain('新设备 新手机 请求加入');

  // "确认" only acknowledges the SAS locally (like the desktop); it does not
  // send the pairing confirmation for the candidate.
  await act(async () => {
    button(renderer!, '确认').props.onPress();
  });
  expect(JSON.stringify(renderer.toJSON())).not.toContain(
    '请核对新设备的验证码',
  );
  expect(JSON.stringify(renderer.toJSON())).toContain('查看验证码');

  await act(async () => {
    button(renderer!, '查看验证码').props.onPress();
  });
  expect(JSON.stringify(renderer.toJSON())).toContain('请核对新设备的验证码');

  await act(async () => {
    renderer!.update(
      <ServerSection
        snapshot={snapshot({
          pairingOutcome: {
            id: 1,
            tone: 'success',
            message: '新设备已加入并完成配对，现在可以给它发送剪贴板和文件。',
          },
        })}
        onBack={() => undefined}
      />,
    );
  });
  const closed = JSON.stringify(renderer.toJSON());
  expect(closed).not.toContain('请核对新设备的验证码');
  expect(closed).not.toContain('查看验证码');
  expect(closed).toContain('生成配对码');
  expect(mockCancelPairingInvitation).not.toHaveBeenCalled();

  await act(async () => {
    renderer?.unmount();
  });
});

test('closing the pairing code cancels the runtime invitation', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <ServerSection snapshot={snapshot()} onBack={() => undefined} />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');
  mockCancelPairingInvitation.mockClear();

  await act(async () => {
    button(renderer!, '生成配对码').props.onPress();
    await flush();
  });
  await act(async () => {
    button(renderer!, '关闭配对码').props.onPress();
  });

  expect(mockCancelPairingInvitation).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(renderer.toJSON())).not.toContain('重新生成配对码');

  await act(async () => {
    renderer?.unmount();
  });
});

test('the connected shell shows a pairing outcome toast that can be dismissed', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <Layout
        snapshot={snapshot({
          pairingOutcome: {
            id: 3,
            tone: 'success',
            message: '配对成功。正在开始同步。',
          },
        })}
      />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');

  expect(JSON.stringify(renderer.toJSON())).toContain(
    '配对成功。正在开始同步。',
  );
  const close = renderer.root.findAll(
    node =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === '关闭提示' &&
      typeof node.props.onPress === 'function',
  )[0];
  expect(close).toBeTruthy();
  await act(async () => {
    close.props.onPress();
  });
  expect(JSON.stringify(renderer.toJSON())).not.toContain(
    '配对成功。正在开始同步。',
  );

  await act(async () => {
    renderer?.unmount();
  });
});

test('the unpaired pairing page lists LAN devices and pairs without pre-creating a group', async () => {
  const lanDeviceId = 'c'.repeat(32);
  mockScanLanDevices.mockClear();
  mockScanLanDevices.mockResolvedValue([
    {
      deviceId: lanDeviceId,
      host: '192.168.1.31',
      port: 51000,
      address: '192.168.1.31:51000',
      name: 'Pixel 9',
    },
  ]);
  mockPairLanDiscovered.mockClear();
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <OnboardingPage
        snapshot={snapshot({phase: 'unpaired', paired: false})}
      />,
    );
    await flush();
  });
  if (!renderer) throw new Error('renderer was not created');

  const page = JSON.stringify(renderer.toJSON());
  expect(page).toContain('LAN · 局域网配对');
  expect(page).toContain('扫描附近设备，进行局域网配对');
  expect(page).toContain('SERVER · 服务器');
  expect(page).toContain('服务器远程接入');
  expect(page).toContain('Pixel 9');
  expect(page).not.toContain('192.168.1.31:51000');
  expect(page).not.toContain('创建仅局域网设备网络');
  expect(mockScanLanDevices).toHaveBeenCalledWith(1800);

  const pairButton = renderer.root.findAll(
    node =>
      node.props.accessibilityRole === 'button' &&
      typeof node.props.accessibilityLabel === 'string' &&
      node.props.accessibilityLabel.startsWith('与局域网设备 ') &&
      typeof node.props.onPress === 'function',
  )[0];
  expect(pairButton).toBeTruthy();
  await act(async () => {
    pairButton.props.onPress();
    await flush();
  });
  expect(mockPairLanDiscovered).toHaveBeenCalledTimes(1);
  expect(mockPairLanDiscovered.mock.calls[0][0]).toBe(lanDeviceId);
  expect(typeof mockPairLanDiscovered.mock.calls[0][1]).toBe('function');

  await act(async () => {
    renderer?.unmount();
  });
});

test('the join SAS dialog names the device that sent the invitation', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <OnboardingPage
        snapshot={snapshot({
          phase: 'unpaired',
          paired: false,
          pendingJoinSas: '123456',
          pendingJoinInviterName: '书房电脑',
          pendingJoinInviterId: 'b'.repeat(32),
        })}
      />,
    );
    await flush();
  });
  if (!renderer) throw new Error('renderer was not created');

  const page = JSON.stringify(renderer.toJSON());
  expect(page).toContain('来自 书房电脑 的邀请');
  expect(page).toContain('123456');

  await act(async () => {
    renderer?.unmount();
  });
});

test('a valid scanned pairing code starts pairing and is labelled as joining', async () => {
  mockScanQrCode.mockReset();
  mockPair.mockReset();
  mockPair.mockImplementation(
    async (
      _uri: string,
      confirmSAS: (
        sas: string,
        peer: {deviceId: Uint8Array; name?: string},
      ) => Promise<boolean>,
    ) => {
      await confirmSAS('123456', {
        deviceId: new Uint8Array(16).fill(9),
        name: '书房电脑',
      });
    },
  );
  const pairingUri = encodePairingURI({
    groupId: new Uint8Array(16).fill(1),
    inviterDeviceId: new Uint8Array(16).fill(2),
    token: new Uint8Array(32).fill(3),
    expiresAtMs: Date.now() + 60_000,
  });
  mockScanQrCode.mockResolvedValue(pairingUri);

  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <OnboardingPage
        snapshot={snapshot({phase: 'unpaired', paired: false})}
      />,
    );
    await flush();
  });
  if (!renderer) throw new Error('renderer was not created');

  await act(async () => {
    button(renderer!, '扫码').props.onPress();
    await flush();
  });
  expect(mockPair).toHaveBeenCalledTimes(1);
  expect(mockPair.mock.calls[0][0]).toBe(pairingUri);

  const page = JSON.stringify(renderer.toJSON());
  expect(page).toContain('加入「书房电脑」的设备网络');
  expect(page).not.toContain('来自 书房电脑 的邀请');
  expect(page).toContain('123456');

  await act(async () => {
    button(renderer!, '不一致，取消').props.onPress();
    await flush();
  });
  await act(async () => {
    renderer?.unmount();
  });
});
