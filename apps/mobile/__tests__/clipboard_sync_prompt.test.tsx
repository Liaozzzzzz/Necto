import React from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {AppState} from 'react-native';
import ReactTestRenderer, {act} from 'react-test-renderer';
import Layout from '@/Layout';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import {loadDismissedClipboardSignatures} from '@/services/clipboard-dismissals';
import {nectoNative} from '@/services/native';
import type {RuntimeSnapshot} from '@/services/runtime';

jest.mock('@/services/native', () => ({
  nectoNative: {readClipboard: jest.fn()},
  quicBridge: null,
}));

const readClipboard = nectoNative!.readClipboard as jest.Mock;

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
    ...overrides,
  };
}

function clip(text: string) {
  return {hasText: true, sensitive: false, text};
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

function changeHandler(): (state: string) => void {
  const calls = (AppState.addEventListener as jest.Mock).mock.calls.filter(
    ([event]) => event === 'change',
  );
  return calls[calls.length - 1][1];
}

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
  readClipboard.mockReset();
  readClipboard.mockResolvedValue(null);
});

afterEach(() => {
  jest.restoreAllMocks();
});

test('offers new clipboard text, sends the confirmed snapshot and reports success', async () => {
  const copy = clip('刚复制的一段文字');
  readClipboard.mockResolvedValue(copy);
  const sendClipboardSnapshot = jest
    .spyOn(runtime, 'sendClipboardSnapshot')
    .mockResolvedValue('sent');
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <Layout snapshot={snapshot()} />,
    );
    await flush();
  });
  if (!renderer) throw new Error('renderer was not created');

  expect(readClipboard).toHaveBeenCalledTimes(1);
  let rendered = JSON.stringify(renderer.toJSON());
  expect(rendered).toContain('同步当前剪贴板？');
  expect(rendered).toContain('刚复制的一段文字');

  await act(async () => {
    button(renderer!, '同步到其他设备').props.onPress();
    await flush();
  });

  expect(sendClipboardSnapshot).toHaveBeenCalledWith(copy);
  rendered = JSON.stringify(renderer.toJSON());
  expect(rendered).not.toContain('同步当前剪贴板？');
  expect(rendered).toContain('已同步当前剪贴板内容。');

  await act(async () => {
    renderer?.unmount();
  });
});

test('saves a foreground clipboard snapshot locally when no access group exists', async () => {
  const copy = clip('仅保存在本机');
  readClipboard.mockResolvedValue(copy);
  const capture = jest
    .spyOn(runtime, 'captureLocalClipboardSnapshot')
    .mockResolvedValue(true);
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <Layout snapshot={snapshot({phase: 'unpaired', paired: false})} />,
    );
    await flush();
  });
  expect(capture).toHaveBeenCalledWith(copy);
  expect(JSON.stringify(renderer!.toJSON())).not.toContain('同步当前剪贴板？');
  await act(async () => {
    renderer?.unmount();
  });
});

test('stays quiet when the clipboard is already in recent history or is sensitive', async () => {
  const alreadySynced = clip('这台设备已经同步过');
  readClipboard.mockResolvedValue(alreadySynced);
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <Layout
        snapshot={snapshot({
          history: [
            {
              id: 'row-1',
              direction: 'out',
              kind: 'text',
              text: '这台设备已经同步过',
              atMs: Date.now(),
            },
          ],
        })}
      />,
    );
    await flush();
  });
  if (!renderer) throw new Error('renderer was not created');
  expect(JSON.stringify(renderer.toJSON())).not.toContain('同步当前剪贴板？');
  await act(async () => {
    renderer?.unmount();
  });

  readClipboard.mockResolvedValue({
    hasText: true,
    sensitive: true,
    text: '密码不能读',
  });
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <Layout snapshot={snapshot()} />,
    );
    await flush();
  });
  const rendered = JSON.stringify(renderer!.toJSON());
  expect(rendered).not.toContain('同步当前剪贴板？');
  expect(rendered).not.toContain('密码不能读');
  await act(async () => {
    renderer?.unmount();
  });
});

test('does not offer clipboard sharing on the first home screen after pairing', async () => {
  readClipboard.mockResolvedValue(clip('配对前复制的内容'));
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <Layout
        snapshot={snapshot({
          phase: 'connecting',
          pairingOutcome: {id: 1, tone: 'success', message: '配对成功。正在开始同步。'},
        })}
      />,
    );
    await flush();
  });
  if (!renderer) throw new Error('renderer was not created');
  expect(readClipboard).not.toHaveBeenCalled();
  expect(JSON.stringify(renderer.toJSON())).not.toContain('同步当前剪贴板？');

  // Returning from the QR scanner can emit a stray active event without the
  // hook ever seeing a background transition.
  await act(async () => {
    changeHandler()('active');
    await flush();
  });
  expect(readClipboard).not.toHaveBeenCalled();
  expect(JSON.stringify(renderer.toJSON())).not.toContain('同步当前剪贴板？');

  await act(async () => {
    changeHandler()('background');
    await flush();
    changeHandler()('active');
    await flush();
  });
  expect(readClipboard).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(renderer.toJSON())).toContain('配对前复制的内容');

  await act(async () => {
    renderer?.unmount();
  });
});

test('checks again when the paired app returns to the foreground', async () => {
  readClipboard
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(clip('后台复制的新内容'));
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <Layout snapshot={snapshot()} />,
    );
    await flush();
  });
  if (!renderer) throw new Error('renderer was not created');
  expect(readClipboard).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(renderer.toJSON())).not.toContain('同步当前剪贴板？');

  await act(async () => {
    changeHandler()('background');
    await flush();
  });
  expect(readClipboard).toHaveBeenCalledTimes(1);

  await act(async () => {
    changeHandler()('active');
    await flush();
  });
  expect(readClipboard).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(renderer.toJSON())).toContain('后台复制的新内容');
  await act(async () => {
    renderer?.unmount();
  });
});

test('closes the offer if the content reaches history while it is open', async () => {
  readClipboard.mockResolvedValue(clip('稍后从另一条路径同步'));
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <Layout snapshot={snapshot()} />,
    );
    await flush();
  });
  if (!renderer) throw new Error('renderer was not created');
  expect(JSON.stringify(renderer.toJSON())).toContain('同步当前剪贴板？');

  await act(async () => {
    renderer!.update(
      <Layout
        snapshot={snapshot({
          history: [
            {
              id: 'row-2',
              direction: 'out',
              kind: 'text',
              text: '稍后从另一条路径同步',
              atMs: Date.now(),
            },
          ],
        })}
      />,
    );
    await flush();
  });
  expect(JSON.stringify(renderer.toJSON())).not.toContain('同步当前剪贴板？');
  await act(async () => {
    renderer?.unmount();
  });
});

test('keeps the dialog open with an error when syncing fails and allows dismissal', async () => {
  readClipboard.mockResolvedValue(clip('暂时发不出去'));
  jest
    .spyOn(runtime, 'sendClipboardSnapshot')
    .mockRejectedValue(new Error('未连接服务器，且没有可用的局域网设备。'));
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <Layout snapshot={snapshot()} />,
    );
    await flush();
  });
  if (!renderer) throw new Error('renderer was not created');

  await act(async () => {
    button(renderer!, '同步到其他设备').props.onPress();
    await flush();
  });
  let rendered = JSON.stringify(renderer.toJSON());
  expect(rendered).toContain('未连接服务器，且没有可用的局域网设备。');
  expect(rendered).toContain('同步当前剪贴板？');

  await act(async () => {
    button(renderer!, '暂不同步').props.onPress();
    await flush();
  });
  rendered = JSON.stringify(renderer.toJSON());
  expect(rendered).not.toContain('同步当前剪贴板？');
  expect(rendered).not.toContain('未连接服务器，且没有可用的局域网设备。');
  await act(async () => {
    renderer?.unmount();
  });
});

test('a dismissed clipboard is remembered across re-entry and app restart', async () => {
  const dismissedCopy = clip('以后不再提醒的内容');
  readClipboard.mockResolvedValue(dismissedCopy);
  const sendClipboardSnapshot = jest.spyOn(runtime, 'sendClipboardSnapshot');
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <Layout snapshot={snapshot()} />,
    );
    await flush();
  });
  if (!renderer) throw new Error('renderer was not created');
  expect(JSON.stringify(renderer.toJSON())).toContain('以后不再提醒的内容');

  await act(async () => {
    button(renderer!, '暂不同步').props.onPress();
    await flush();
  });
  expect(JSON.stringify(renderer.toJSON())).not.toContain('同步当前剪贴板？');
  expect(sendClipboardSnapshot).not.toHaveBeenCalled();
  expect((await loadDismissedClipboardSignatures()).size).toBe(1);

  await act(async () => {
    changeHandler()('background');
    await flush();
    changeHandler()('active');
    await flush();
  });
  expect(JSON.stringify(renderer.toJSON())).not.toContain('同步当前剪贴板？');

  await act(async () => {
    renderer?.unmount();
  });
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <Layout snapshot={snapshot()} />,
    );
    await flush();
  });
  expect(JSON.stringify(renderer!.toJSON())).not.toContain('同步当前剪贴板？');

  await act(async () => {
    readClipboard.mockResolvedValue(clip('另一条还没忽略的内容'));
    changeHandler()('background');
    await flush();
    changeHandler()('active');
    await flush();
  });
  expect(JSON.stringify(renderer!.toJSON())).toContain('另一条还没忽略的内容');
  await act(async () => {
    renderer?.unmount();
  });
});
