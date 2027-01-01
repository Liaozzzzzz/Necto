import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { ToastProvider } from '@/components';
import { DeviceSection } from '@/pages/settings/DeviceSettings';
import type { RuntimeSnapshot } from '@/services/runtime';

jest.mock('@/services/app-runtime', () => ({
  mobileRuntime: { setDeviceName: jest.fn(async () => undefined) },
}));
jest.mock('@/services/native', () => ({
  nectoNative: { getAppVersion: jest.fn(async () => '1.0-dev') },
}));

test('the merged device and about card shows the app version without redundant hints', async () => {
  const snapshot = {
    deviceName: 'Android · Test phone',
    deviceId: 'a'.repeat(32),
    model: 'Test phone',
  } as RuntimeSnapshot;
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <ToastProvider>
        <DeviceSection snapshot={snapshot} onBack={jest.fn()} />
      </ToastProvider>,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  if (!renderer) throw new Error('renderer was not created');
  const page = JSON.stringify(renderer.toJSON());

  expect(page).toContain('关于本机');
  expect(page).toContain('App 版本');
  expect(page).toContain('v1.0-dev');
  expect(page).toContain('设备 ID');
  expect(page).not.toContain('设备密钥不会改变，已有配对无需重新建立。');
  expect(page).not.toContain('Necto 手机版');

  await act(async () => {
    renderer?.unmount();
  });
});
