import AsyncStorage from '@react-native-async-storage/async-storage';
import {ClipKind, type DeviceClipRecord} from '@necto/core-ts';

jest.mock('@/services/native', () => ({
  nectoNative: {
    writeClipboard: jest.fn(async () => true),
    writeClipboardRich: jest.fn(async () => true),
    historyReplaceAll: jest.fn(async () => 0),
    updateStatus: jest.fn(async () => undefined),
  },
  quicBridge: null,
}));

import {nectoNative} from '@/services/native';
import {MobileRuntime} from '@/services/runtime';

const native = nectoNative as unknown as {
  writeClipboard: jest.Mock;
  writeClipboardRich: jest.Mock;
};

function incoming(overrides: Partial<DeviceClipRecord> = {}): DeviceClipRecord {
  return {
    eventId: new Uint8Array(16).fill(1),
    origin: new Uint8Array(16).fill(2),
    seq: 1,
    contentId: new Uint8Array(32).fill(3),
    createdAtMs: 1_700_000_000_000,
    receivedAtMs: 1_700_000_000_001,
    kind: ClipKind.Text,
    text: 'secret',
    sensitive: true,
    pinned: false,
    ...overrides,
  };
}

async function handle(
  runtime: MobileRuntime,
  record: DeviceClipRecord,
): Promise<void> {
  await (
    runtime as unknown as {
      handleIncomingClip(record: DeviceClipRecord): Promise<void>;
    }
  ).handleIncomingClip(record);
}

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
});

test('a sensitive text clip is stored for manual use without touching the clipboard', async () => {
  const runtime = new MobileRuntime();
  await handle(runtime, incoming());

  expect(native.writeClipboard).not.toHaveBeenCalled();
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    direction: 'in',
    kind: 'text',
    text: 'secret',
    sensitive: true,
    sensitiveRule: 'peer',
  });
});

test('a sensitive rich clip keeps its payload for later copying without being applied', async () => {
  const html = new TextEncoder().encode('<b>secret</b>');
  const runtime = new MobileRuntime();
  await handle(
    runtime,
    incoming({
      kind: ClipKind.HTML,
      text: '',
      inline: html,
      preview: 'secret',
      mime: 'text/html',
    }),
  );

  expect(native.writeClipboard).not.toHaveBeenCalled();
  expect(native.writeClipboardRich).not.toHaveBeenCalled();
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    direction: 'in',
    kind: 'text',
    clipKind: 'html',
    text: 'secret',
    sensitive: true,
  });
  expect(runtime.getSnapshot().history[0].payloadBase64).toBeTruthy();
});

test('non-sensitive incoming text still writes the system clipboard', async () => {
  const runtime = new MobileRuntime();
  await handle(runtime, incoming({text: 'normal text', sensitive: false, createdAtMs: Date.now()}));

  expect(native.writeClipboard).toHaveBeenCalledWith('normal text');
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    text: 'normal text',
  });
  expect(runtime.getSnapshot().history[0].sensitive).toBeFalsy();
});

test('a received rich clip stays in history when Android rejects the clipboard write', async () => {
  const runtime = new MobileRuntime();
  native.writeClipboardRich.mockRejectedValueOnce(new Error('clipboard denied'));
  const html = new TextEncoder().encode('<b>received over LAN</b>');

  await expect(handle(runtime, incoming({
    kind: ClipKind.HTML,
    text: '',
    inline: html,
    preview: 'received over LAN',
    mime: 'text/html',
    sensitive: false,
    createdAtMs: Date.now(),
  }))).resolves.toBeUndefined();

  expect(runtime.getSnapshot().history[0]).toMatchObject({
    direction: 'in',
    kind: 'text',
    clipKind: 'html',
    text: 'received over LAN',
  });
  expect(runtime.getSnapshot().history[0].payloadBase64).toBeTruthy();
  expect(runtime.getSnapshot().error).toBe('写入系统剪贴板失败，请稍后重试。');
});

test('a repeated sensitive event does not add a duplicate history row', async () => {
  const runtime = new MobileRuntime();
  const record = incoming();
  await handle(runtime, record);
  await handle(runtime, record);

  expect(runtime.getSnapshot().history).toHaveLength(1);
  expect(native.writeClipboard).not.toHaveBeenCalled();
});
