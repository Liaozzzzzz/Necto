import React from 'react';
import ReactTestRenderer, {act} from 'react-test-renderer';
import {SendPage} from '@/pages/send';
import {mobileRuntime as runtime} from '@/services/app-runtime';
import {AppToastProvider} from '@/components';
import type {RuntimeSnapshot} from '@/services/runtime';

function snapshot(): RuntimeSnapshot {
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
  };
}

function findButton(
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

afterEach(() => {
  jest.restoreAllMocks();
});

test('the content composer sends composed text and clears the draft', async () => {
  const sendText = jest.spyOn(runtime, 'sendText').mockResolvedValue('hub');
  const onDraftChange = jest.fn();
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <AppToastProvider>
        <SendPage
          snapshot={snapshot()}
          draft="hello phone"
          onDraftChange={onDraftChange}
        />
      </AppToastProvider>,
    );
  });
  if (!renderer) throw new Error('renderer was not created');
  const view = renderer;

  await act(async () => {
    await findButton(view, '发送').props.onPress();
  });

  expect(sendText).toHaveBeenCalledWith('hello phone', {localFirst: true});
  expect(onDraftChange).toHaveBeenCalledWith('');
  expect(JSON.stringify(view.toJSON())).toContain('已发送给其他设备。');
  await act(async () => {
    renderer?.unmount();
  });
});

test('sensitive composed text stays local and keeps the draft', async () => {
  const sendText = jest
    .spyOn(runtime, 'sendText')
    .mockResolvedValue('saved-local');
  const onDraftChange = jest.fn();
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <AppToastProvider>
        <SendPage
          snapshot={snapshot()}
          draft="password: hunter2"
          onDraftChange={onDraftChange}
        />
      </AppToastProvider>,
    );
  });
  if (!renderer) throw new Error('renderer was not created');
  const view = renderer;

  await act(async () => {
    await findButton(view, '发送').props.onPress();
  });

  expect(sendText).toHaveBeenCalledWith('password: hunter2', {localFirst: true});
  expect(onDraftChange).not.toHaveBeenCalled();
  const serialized = JSON.stringify(view.toJSON());
  expect(serialized).toContain(
    '这条内容被识别为敏感，只保存在本机历史，尚未发送。可在历史中确认发送。',
  );
  expect(serialized).not.toContain('已发送给其他设备。');
  await act(async () => {
    renderer?.unmount();
  });
});

test('send errors use the toast host instead of a top-of-page banner', async () => {
  jest.spyOn(runtime, 'sendText').mockRejectedValue(new Error('网络不可用'));
  let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <AppToastProvider>
        <SendPage
          snapshot={snapshot()}
          draft="hello phone"
          onDraftChange={jest.fn()}
        />
      </AppToastProvider>,
    );
  });
  if (!renderer) throw new Error('renderer was not created');
  const view = renderer;

  await act(async () => {
    await findButton(view, '发送').props.onPress();
  });

  const serialized = JSON.stringify(view.toJSON());
  expect(serialized.match(/"accessibilityRole":"alert"/g) ?? []).toHaveLength(
    1,
  );
  expect(serialized).toContain('网络不可用');

  await act(async () => {
    renderer?.unmount();
  });
});
