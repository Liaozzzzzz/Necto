import {
  ClipKind,
  encodeBase64,
  generateIdentity,
  type DeviceIdentity,
  type DeviceSession,
  type DeviceSessionState,
} from '@necto/core-ts';
import { toHex, type StoredBinding } from '@/services/serialization';

jest.mock('@/services/native', () => ({
  nectoNative: {
    readClipboard: jest.fn(),
    updateStatus: jest.fn(async () => undefined),
  },
  quicBridge: null,
}));

import { nectoNative } from '@/services/native';
import { MobileRuntime } from '@/services/runtime';

const readClipboard = nectoNative!.readClipboard as jest.Mock;

function runtimeWithOnlineSession(sendClip: jest.Mock): MobileRuntime {
  const runtime = new MobileRuntime();
  const identity: DeviceIdentity = generateIdentity();
  const state: DeviceSessionState = {
    nextSeq: 1,
    keys: [{ epoch: 1, key: new Uint8Array(32).fill(2) }],
    seenMessageIds: [],
    seenEventIds: [],
    peers: [],
  };
  const binding: StoredBinding = {
    url: 'ws://example/ws/v1',
    deviceId: encodeBase64(new Uint8Array(16).fill(0xab)),
    ed25519Public: encodeBase64(generateIdentity().ed25519Public),
    groupId: encodeBase64(new Uint8Array(16).fill(1)),
  };
  const internal = runtime as unknown as {
    identity: DeviceIdentity;
    binding: StoredBinding;
    state: DeviceSessionState;
    phase: string;
    session: DeviceSession | null;
  };
  internal.identity = identity;
  internal.binding = binding;
  internal.state = state;
  internal.phase = 'online';
  internal.session = { devices: () => [], sendClip } as unknown as DeviceSession;
  return runtime;
}

beforeEach(() => {
  jest.clearAllMocks();
});

test('a confirmed clipboard snapshot is sent without reading the clipboard again', async () => {
  const eventId = new Uint8Array(16).fill(7);
  const sendClip = jest.fn(async (..._args: unknown[]) => ({ eventId }));
  const runtime = runtimeWithOnlineSession(sendClip);
  const confirmed = {
    hasText: true,
    sensitive: false,
    text: 'preview',
    html: '<b>confirmed</b>',
  };

  await runtime.sendClipboardSnapshot(confirmed);

  expect(readClipboard).not.toHaveBeenCalled();
  expect(sendClip).toHaveBeenCalledTimes(1);
  const [kind, payload, options] = sendClip.mock.calls[0];
  expect(kind).toBe(ClipKind.HTML);
  expect(new TextDecoder().decode(payload as Uint8Array)).toBe('<b>confirmed</b>');
  expect(options).toMatchObject({ mime: 'text/html', preview: 'preview' });
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    kind: 'text',
    direction: 'out',
    clipKind: 'html',
  });
});

test('a sensitive snapshot is refused instead of being sent', async () => {
  const sendClip = jest.fn();
  const runtime = runtimeWithOnlineSession(sendClip);
  await expect(
    runtime.sendClipboardSnapshot({
      hasText: true,
      sensitive: true,
      text: 'secret',
    }),
  ).rejects.toThrow('敏感');
  expect(sendClip).not.toHaveBeenCalled();
});

test('a heuristically sensitive snapshot is kept locally instead of being sent', async () => {
  const sendClip = jest.fn();
  const runtime = runtimeWithOnlineSession(sendClip);

  await expect(
    runtime.sendClipboardSnapshot({
      hasText: true,
      sensitive: false,
      text: 'password: hunter2',
    }),
  ).resolves.toBe('saved-local');

  expect(sendClip).not.toHaveBeenCalled();
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    direction: 'local',
    kind: 'text',
    sensitive: true,
    sensitiveRule: 'password_field',
  });
});

test('the explicit current-clipboard action keeps sensitive content local', async () => {
  const sendClip = jest.fn();
  const runtime = runtimeWithOnlineSession(sendClip);
  readClipboard.mockResolvedValue({
    hasText: true,
    sensitive: false,
    text: 'api key ghp_abcdefghijklmnopqrstuvwxyz0123456789',
  });

  await expect(runtime.sendClipboardRich()).resolves.toBe('saved-local');

  expect(sendClip).not.toHaveBeenCalled();
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    direction: 'local',
    sensitive: true,
    sensitiveRule: 'token_prefix',
  });
});

test('an online sender tries its paired LAN peer before the hub for rich clips', async () => {
  const eventId = new Uint8Array(16).fill(9);
  const sendClip = jest.fn(async (..._args: unknown[]) => ({ eventId }));
  const runtime = runtimeWithOnlineSession(sendClip);
  const peer = generateIdentity();
  const internal = runtime as unknown as {
    state: DeviceSessionState;
  };
  internal.state = {
    ...internal.state,
    peers: [
      {
        deviceId: peer.deviceId,
        name: 'Office PC',
        online: false,
        platform: 1,
        capabilities: 0x1f,
        idPub: peer.ed25519Public,
        xPub: peer.x25519Public,
      },
    ],
  };
  const sendToPeer = jest
    .spyOn(
      runtime as unknown as {
        sendClipToPeer(
          deviceIdHex: string,
          kind: number,
          payload: Uint8Array,
          options: { mime?: string; preview?: string },
        ): Promise<{ origin: 'lan'; eventId: string }>;
      },
      'sendClipToPeer',
    )
    .mockResolvedValue({ origin: 'lan', eventId: 'd'.repeat(32) });

  await runtime.sendClipboardSnapshot({
    hasText: true,
    sensitive: false,
    text: 'preview',
    html: '<b>over LAN</b>',
  });

  expect(sendToPeer).toHaveBeenCalledTimes(1);
  expect(sendToPeer.mock.calls[0][0]).toBe(toHex(peer.deviceId));
  expect(sendClip).not.toHaveBeenCalled();
  expect(runtime.getSnapshot().history[0]).toMatchObject({
    kind: 'text',
    direction: 'out',
    clipKind: 'html',
  });
  sendToPeer.mockRestore();
});
