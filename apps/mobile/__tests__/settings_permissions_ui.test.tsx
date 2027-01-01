import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { ContentMaskAll, ContentType } from '@necto/core-ts';
import { PermissionSection } from '@/pages/settings/PermissionSettings';
import { mobileRuntime as runtime } from '@/services/app-runtime';
import type { RuntimeSnapshot } from '@/services/runtime';

jest.mock('@/services/app-runtime', () => ({
  mobileRuntime: { setSyncPermissions: jest.fn(async () => undefined) },
}));

const setSyncPermissions = runtime.setSyncPermissions as jest.Mock;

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
    syncPermissions: { sendMask: ContentMaskAll, recvMask: ContentMaskAll },
    ...overrides,
  };
}

function switchByLabel(renderer: ReactTestRenderer.ReactTestRenderer, label: string) {
  return renderer.root.findAll(
    (node) =>
      node.props.accessibilityRole === 'switch' &&
      node.props.accessibilityLabel === label &&
      typeof node.props.onPress === 'function',
  )[0];
}

beforeEach(() => {
  jest.clearAllMocks();
  setSyncPermissions.mockResolvedValue(undefined);
});

test('global category switches list all content kinds and save through the runtime', async () => {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(<PermissionSection snapshot={snapshot()} onBack={jest.fn()} />);
  });
  if (!renderer) throw new Error('renderer was not created');

  const page = JSON.stringify(renderer.toJSON());
  for (const label of ['文本', '链接', 'HTML', '富文本', '图片', '文件', '颜色']) {
    expect(page).toContain(`允许发送${label}`);
  }
  expect(switchByLabel(renderer, '允许发送文本').props.accessibilityState.checked).toBe(true);

  await act(async () => {
    switchByLabel(renderer!, '允许发送文本').props.onPress();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const afterSendText = ContentMaskAll ^ (1 << ContentType.Text);
  expect(setSyncPermissions).toHaveBeenCalledWith({
    sendMask: afterSendText,
    recvMask: ContentMaskAll,
  });
  expect(switchByLabel(renderer, '允许发送文本').props.accessibilityState.checked).toBe(false);

  await act(async () => {
    switchByLabel(renderer!, '允许接收文件').props.onPress();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(setSyncPermissions).toHaveBeenLastCalledWith({
    sendMask: afterSendText,
    recvMask: ContentMaskAll ^ (1 << ContentType.File),
  });

  await act(async () => {
    renderer?.unmount();
  });
});
