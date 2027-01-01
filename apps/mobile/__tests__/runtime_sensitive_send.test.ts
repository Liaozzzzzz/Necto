import {
  ClipKind,
  encodeBase64,
  generateIdentity,
  type DeviceIdentity,
  type DeviceSession,
  type DeviceSessionState,
} from '@necto/core-ts';
import type { StoredBinding } from '@/services/serialization';

jest.mock('@/services/native', () => ({
  nectoNative: {
    updateStatus: jest.fn(async () => undefined),
  },
  quicBridge: null,
}));

import { MobileRuntime } from '@/services/runtime';
import type { HistoryEntry } from '@/services/serialization';

function runtimeWithOnlineSession(sendClip: jest.Mock): MobileRuntime {
  const runtime = new MobileRuntime();
  const identity: DeviceIdentity = generateIdentity();
  const peerIdentity = generateIdentity();
  const state: DeviceSessionState = {
    nextSeq: 1,
    keys: [{ epoch: 1, key: new Uint8Array(32).fill(2) }],
    seenMessageIds: [],
    seenEventIds: [],
    peers: [
      {
        deviceId: peerIdentity.deviceId,
        name: 'Office PC',
        online: false,
        platform: 1,
        capabilities: 0x1f,
        idPub: peerIdentity.ed25519Public,
        xPub: peerIdentity.x25519Public,
      },
    ],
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

test('capturing a heuristic-sensitive clipboard snapshot keeps it local and marked', async () => {
  const runtime = new MobileRuntime();
  const internal = runtime as unknown as { history: HistoryEntry[] };
  const captured = await runtime.captureLocalClipboardSnapshot({
    hasText: true,
    sensitive: false,
    text: 'api key ghp_abcdefghijklmnopqrstuvwxyz0123456789',
  });
  expect(captured).toBe(true);
  expect(internal.history[0]).toMatchObject({
    direction: 'local',
    sensitive: true,
    sensitiveRule: 'token_prefix',
  });
});

test('sendText keeps heuristic-sensitive text local instead of sending it', async () => {
  const sendClip = jest.fn();
  const runtime = runtimeWithOnlineSession(sendClip);
  const internal = runtime as unknown as { history: HistoryEntry[] };

  await expect(runtime.sendText('password: hunter2 do not send')).resolves.toBe('saved-local');

  expect(sendClip).not.toHaveBeenCalled();
  expect(internal.history[0]).toMatchObject({
    direction: 'local',
    kind: 'text',
    sensitive: true,
    sensitiveRule: 'password_field',
  });
});

test('sendText does not duplicate the local row for the same sensitive text', async () => {
  const runtime = runtimeWithOnlineSession(jest.fn());
  const internal = runtime as unknown as { history: HistoryEntry[] };

  await runtime.sendText('password: hunter2 do not send');
  await runtime.sendText('password: hunter2 do not send');

  expect(internal.history).toHaveLength(1);
});

test('confirm-send keeps an ordinary record ordinary', async () => {
  const eventId = new Uint8Array(16).fill(7);
  const sendClip = jest.fn(async (..._args: unknown[]) => ({ eventId }));
  const runtime = runtimeWithOnlineSession(sendClip);
  const internal = runtime as unknown as {
    history: HistoryEntry[];
    state: DeviceSessionState;
  };
  const id = '07'.repeat(16);
  internal.history = [
    {
      id,
      direction: 'local',
      kind: 'text',
      text: 'ordinary text',
      atMs: Date.now(),
    },
  ];

  await runtime.confirmSendHistoryEntry(id);

  const [, , options] = sendClip.mock.calls[0];
  expect(options).toMatchObject({ sensitive: false });
  expect(internal.history[0]).toMatchObject({ direction: 'out' });
  expect(internal.history[0].sensitive).toBeUndefined();
});

test('confirm-send reuses the stored event and origin ids and marks the copy sensitive', async () => {
  const eventId = new Uint8Array(16).fill(7);
  const sendClip = jest.fn(async (..._args: unknown[]) => ({ eventId }));
  const runtime = runtimeWithOnlineSession(sendClip);
  const internal = runtime as unknown as {
    history: HistoryEntry[];
    state: DeviceSessionState;
  };
  const id = '07'.repeat(16);
  internal.history = [
    {
      id,
      direction: 'local',
      kind: 'text',
      text: 'password: hunter2',
      sensitive: true,
      sensitiveRule: 'password_field',
      atMs: Date.now(),
    },
  ];

  await runtime.confirmSendHistoryEntry(id);

  expect(sendClip).toHaveBeenCalledTimes(1);
  const [kind, payload, options] = sendClip.mock.calls[0];
  expect(kind).toBe(ClipKind.Text);
  expect(new TextDecoder().decode(payload as Uint8Array)).toBe('password: hunter2');
  expect(options).toMatchObject({
    sensitive: true,
    eventId,
    originId: eventId,
  });
  expect(internal.history[0]).toMatchObject({
    direction: 'out',
    sensitive: true,
    originId: id,
  });
});
