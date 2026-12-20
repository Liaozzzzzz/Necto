import React from 'react';
import ReactTestRenderer, {act} from 'react-test-renderer';
import {ConnectedShell} from '../src/connected/ConnectedShell';
import {DevicesTab} from '../src/connected/DevicesTab';
import type {RuntimeSnapshot} from '../src/runtime';

const mockCreatePairingInvitation = jest.fn(async () => ({
  uri: 'necto://pair?knot=0123456789abcdef0123456789abcdef&t=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef&d=0123456789abcdef0123456789abcdef&e=1&x=123&exp=9999999999999',
  expiresAtMs: Date.now() + 300_000,
}));
const mockCancelPairingInvitation = jest.fn();

jest.mock('../src/appRuntime', () => ({
  mobileRuntime: {
    createPairingInvitation: () => mockCreatePairingInvitation(),
    cancelPairingInvitation: () => mockCancelPairingInvitation(),
    reconnectNow: jest.fn(async () => undefined),
  },
}));
jest.mock('../src/native', () => ({
  nectoNative: {encodeQr: jest.fn(async () => '')},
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

function button(
  renderer: ReactTestRenderer.ReactTestRenderer,
  label: string,
) {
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
      <DevicesTab snapshot={snapshot()} />,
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
    pairingInviteExpiresAtMs: Date.now() + 300_000,
  });
  await act(async () => {
    renderer!.update(<DevicesTab snapshot={pending} />);
  });
  expect(JSON.stringify(renderer.toJSON())).toContain('请核对新设备的验证码');
  expect(JSON.stringify(renderer.toJSON())).toContain('123456');

  // "确认" only acknowledges the SAS locally (like the desktop); it does not
  // send the pairing confirmation for the candidate.
  await act(async () => {
    button(renderer!, '确认').props.onPress();
  });
  expect(JSON.stringify(renderer.toJSON())).not.toContain('请核对新设备的验证码');
  expect(JSON.stringify(renderer.toJSON())).toContain('查看验证码');

  await act(async () => {
    button(renderer!, '查看验证码').props.onPress();
  });
  expect(JSON.stringify(renderer.toJSON())).toContain('请核对新设备的验证码');

  await act(async () => {
    renderer!.update(
      <DevicesTab
        snapshot={snapshot({
          pairingOutcome: {
            id: 1,
            tone: 'success',
            message: '新设备已加入并完成配对，现在可以给它发送剪贴板和文件。',
          },
        })}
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
      <DevicesTab snapshot={snapshot()} />,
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
      <ConnectedShell
        snapshot={snapshot({
          pairingOutcome: {
            id: 3,
            tone: 'success',
            message: '配对成功。验证码：654321。正在开始同步。',
          },
        })}
      />,
    );
  });
  if (!renderer) throw new Error('renderer was not created');

  expect(JSON.stringify(renderer.toJSON())).toContain(
    '配对成功。验证码：654321。正在开始同步。',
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
    '配对成功。验证码：654321。正在开始同步。',
  );

  await act(async () => {
    renderer?.unmount();
  });
});
