import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import Layout from '@/Layout';
import { mobileRuntime as runtime } from '@/services/app-runtime';
import type { RuntimeSnapshot } from '@/services/runtime';
import { isVisible, visibleText } from '../test-utils/visibility';

function snapshot(overrides: Partial<RuntimeSnapshot> = {}): RuntimeSnapshot {
  return {
    phase: 'online',
    paired: true,
    revoked: false,
    transport: 'quic',
    error: null,
    deviceId: 'a'.repeat(32),
    model: 'vivo V2509A',
    deviceName: 'Android · vivo V2509A',
    devices: [],
    history: [],
    batteryIgnored: false,
    notificationListenerEnabled: true,
    pairingInviteExpiresAtMs: null,
    pairingSas: null,
    pairingCandidateId: null,
    pairingOutcome: null,
    maxConcurrentIncomingFiles: 3,
    autoApplyMaxAgeMinutes: 10,
    fileRetryCount: 5,
    retentionDays: 30,
    retentionItems: 5000,
    ...overrides,
  };
}

function findButton(renderer: ReactTestRenderer.ReactTestRenderer, label: string) {
  return renderer.root.findAll(
    (node) =>
      isVisible(node) &&
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === label &&
      typeof node.props.onPress === 'function',
  )[0];
}

function textOf(renderer: ReactTestRenderer.ReactTestRenderer): string {
  return visibleText(renderer);
}

function findInput(renderer: ReactTestRenderer.ReactTestRenderer, label: string) {
  return renderer.root.findAll(
    (node) => node.props.accessibilityLabel === label && typeof node.props.onChangeText === 'function',
  )[0];
}

async function openTab(renderer: ReactTestRenderer.ReactTestRenderer, testID: string) {
  const tab = renderer.root.findAll(
    (node) => node.props.testID === testID && typeof node.props.onPress === 'function',
  )[0];
  expect(tab).toBeTruthy();
  await act(async () => {
    tab.props.onPress();
  });
}

async function renderSettings() {
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(<Layout snapshot={snapshot()} />);
  });
  if (!renderer) throw new Error('renderer was not created');
  await openTab(renderer, 'tab-settings');
  return renderer;
}

afterEach(() => {
  jest.restoreAllMocks();
});

test('limit rows edit in a dialog and only save after confirmation', async () => {
  const setRetryCount = jest.spyOn(runtime, 'setFileRetryCount').mockResolvedValue(undefined);
  const setRetention = jest.spyOn(runtime, 'setRetentionPolicy').mockResolvedValue(undefined);
  const renderer = await renderSettings();
  await openTab(renderer, 'settings-open-limits');

  expect(textOf(renderer)).toContain('5 次');
  expect(findInput(renderer, '文件发送重试次数')).toBeUndefined();

  await openTab(renderer, 'settings-edit-retry-count');
  expect(textOf(renderer)).toContain('取消');
  let input = findInput(renderer, '文件发送重试次数');
  expect(input.props.value).toBe('5');
  // An unchanged value cannot be submitted.
  expect(findButton(renderer, '保存文件发送重试次数').props.accessibilityState).toMatchObject({ disabled: true });
  await act(async () => {
    input.props.onChangeText('8');
  });
  expect(findButton(renderer, '保存文件发送重试次数').props.accessibilityState).toMatchObject({ disabled: false });
  await act(async () => {
    findButton(renderer, '取消').props.onPress();
  });
  expect(setRetryCount).not.toHaveBeenCalled();
  expect(findInput(renderer, '文件发送重试次数')).toBeUndefined();

  // Reopening starts from the saved value again.
  await openTab(renderer, 'settings-edit-retry-count');
  input = findInput(renderer, '文件发送重试次数');
  expect(input.props.value).toBe('5');
  await act(async () => {
    input.props.onChangeText('8');
  });
  await act(async () => {
    findButton(renderer, '保存文件发送重试次数').props.onPress();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(setRetryCount).toHaveBeenCalledWith(8);
  expect(textOf(renderer)).toContain('已保存文件发送重试次数。');
  expect(findInput(renderer, '文件发送重试次数')).toBeUndefined();

  // Out-of-range input shows the validation text and cannot be confirmed.
  await openTab(renderer, 'settings-edit-retry-count');
  input = findInput(renderer, '文件发送重试次数');
  await act(async () => {
    input.props.onChangeText('99');
  });
  expect(textOf(renderer)).toContain('重试次数需要在 0 到 20 之间。');
  expect(findButton(renderer, '保存文件发送重试次数').props.accessibilityState).toMatchObject({ disabled: true });
  await act(async () => {
    findButton(renderer, '取消').props.onPress();
  });

  await openTab(renderer, 'settings-edit-retention');
  let days = findInput(renderer, '最多保留天数');
  let items = findInput(renderer, '未置顶条目上限');
  expect(days.props.value).toBe('30');
  expect(items.props.value).toBe('5000');
  await act(async () => {
    days.props.onChangeText('14');
  });
  await act(async () => {
    items.props.onChangeText('2000');
  });
  await act(async () => {
    findButton(renderer, '保存剪贴板保留策略').props.onPress();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(setRetention).toHaveBeenCalledWith(14, 2000);
  expect(textOf(renderer)).toContain('已保存剪贴板保留策略。');

  await act(async () => {
    renderer.unmount();
  });
});

test('the device name is renamed in a dialog and cancelled edits are discarded', async () => {
  const setName = jest.spyOn(runtime, 'setDeviceName').mockResolvedValue(undefined);
  const renderer = await renderSettings();
  await openTab(renderer, 'settings-open-device');

  const deviceRow = renderer.root.findAll(
    (node) =>
      node.props.testID === 'settings-edit-device-name' &&
      node.props.accessibilityRole === 'button' &&
      typeof node.props.onPress === 'function',
  )[0];
  expect(deviceRow).toBeTruthy();
  expect(deviceRow.props.accessibilityValue).toMatchObject({
    text: 'Android · vivo V2509A',
  });
  expect(findInput(renderer, '设备名称')).toBeUndefined();

  await act(async () => {
    deviceRow.props.onPress();
  });
  let input = findInput(renderer, '设备名称');
  expect(input.props.value).toBe('Android · vivo V2509A');
  expect(findButton(renderer, '保存设备名称').props.accessibilityState).toMatchObject({ disabled: true });
  await act(async () => {
    input.props.onChangeText('书房手机');
  });
  await act(async () => {
    findButton(renderer, '取消').props.onPress();
  });
  expect(setName).not.toHaveBeenCalled();
  expect(findInput(renderer, '设备名称')).toBeUndefined();

  await act(async () => {
    deviceRow.props.onPress();
  });
  input = findInput(renderer, '设备名称');
  expect(input.props.value).toBe('Android · vivo V2509A');
  await act(async () => {
    input.props.onChangeText('');
  });
  expect(textOf(renderer)).toContain('设备名称不能为空。');
  expect(findButton(renderer, '保存设备名称').props.accessibilityState).toMatchObject({ disabled: true });
  await act(async () => {
    input.props.onChangeText('  书房手机  ');
  });
  await act(async () => {
    findButton(renderer, '保存设备名称').props.onPress();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(setName).toHaveBeenCalledWith('书房手机');
  expect(textOf(renderer)).toContain('设备名称已保存。');
  expect(findInput(renderer, '设备名称')).toBeUndefined();

  await act(async () => {
    renderer.unmount();
  });
});

test('storage management opens as its own settings page with titled cards', async () => {
  const renderer = await renderSettings();
  await openTab(renderer, 'settings-open-storage');

  expect(textOf(renderer)).toContain('存储管理');
  expect(textOf(renderer)).toContain('本地文件暂存');
  expect(textOf(renderer)).toContain('已用 / 上限');
  expect(
    renderer.root.findAll(
      (node) =>
        node.props.testID === 'settings-edit-spool' &&
        node.props.accessibilityRole === 'button' &&
        typeof node.props.onPress === 'function',
    )[0],
  ).toBeTruthy();

  await act(async () => {
    renderer.unmount();
  });
});
