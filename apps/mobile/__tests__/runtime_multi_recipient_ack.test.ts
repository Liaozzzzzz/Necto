import AsyncStorage from '@react-native-async-storage/async-storage';
import { MobileRuntime } from '@/services/runtime';

function hexBytes(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g)!.map((part) => Number.parseInt(part, 16)));
}

function setup() {
  const runtime = new MobileRuntime();
  const internal = runtime as unknown as {
    history: any[];
    handleRemoteClipAck(record: any): void;
  };
  const peerA = '11'.repeat(16);
  const peerB = '22'.repeat(16);
  const primary = 'aa'.repeat(16);
  const second = 'bb'.repeat(16);
  internal.history = [
    {
      id: primary,
      direction: 'out',
      kind: 'text',
      text: 'hello',
      atMs: Date.now(),
      deliveryState: 'pending',
      deliveryPeers: { [peerA]: { state: 'pending' }, [peerB]: { state: 'pending' } },
      deliveryEventPeers: { [second]: peerB },
    },
  ];
  return { runtime, internal, peerA, peerB, primary, second };
}

function ack(senderHex: string, eventHex: string, result: number, reason?: string) {
  return {
    sender: hexBytes(senderHex),
    eventId: hexBytes(eventHex),
    seq: 1,
    result,
    reason,
    appliedAtMs: Date.now(),
  };
}

test('per-recipient acks do not overwrite each other or accept unknown senders', () => {
  const { runtime, internal, peerA, peerB, primary, second } = setup();
  internal.handleRemoteClipAck(ack(peerA, primary, 0));
  let entry = runtime.getSnapshot().history[0];
  expect(entry.deliveryState).toBe('pending');
  expect((entry as any).deliveryPeers[peerA].state).toBe('delivered');

  // A LAN fan-out recipient has its own event id; a rejection is not lost.
  internal.handleRemoteClipAck(ack(peerB, second, 4, 'receive_disabled:image'));
  entry = runtime.getSnapshot().history[0];
  expect(entry.deliveryState).toBe('partial_delivered');
  expect((entry as any).deliveryPeers[peerB].state).toBe('rejected');

  // An unrelated group member cannot settle another recipient's row.
  internal.handleRemoteClipAck(ack('33'.repeat(16), second, 0));
  entry = runtime.getSnapshot().history[0];
  expect((entry as any).deliveryPeers[peerB].state).toBe('rejected');
});

test('one rejected recipient keeps the device pending while another copy is outstanding', () => {
  const { runtime, internal, peerA, peerB, primary } = setup();
  const peerC = '33'.repeat(16);
  internal.history[0].deliveryPeers[peerC] = { state: 'pending' };
  internal.handleRemoteClipAck(ack(peerA, primary, 4, 'receive_disabled:text'));
  const entry = runtime.getSnapshot().history[0];
  expect((entry as any).deliveryPeers[peerA].state).toBe('rejected');
  expect((entry as any).deliveryPeers[peerB].state).toBe('pending');
  expect(entry.deliveryState).toBe('pending');
});

test('a delivered group copy wins over pending and rejected copies for the same device', () => {
  const { runtime, internal, peerA, primary, second } = setup();
  const groupA = 'c1'.repeat(16);
  const groupB = 'c2'.repeat(16);
  internal.history = [
    {
      id: primary,
      direction: 'out',
      kind: 'text',
      text: 'two groups',
      atMs: Date.now(),
      deliveryState: 'pending',
      deliveryPeers: {
        [peerA]: {
          state: 'pending',
          copies: {
            [groupA]: { state: 'pending' },
            [groupB]: { state: 'pending' },
          },
        },
      },
      // The extra group's copy has its own LAN event id.
      deliveryEventPeers: { [second]: peerA },
    },
  ];

  internal.handleRemoteClipAck({ ...ack(peerA, primary, 0), groupId: hexBytes(groupA) });
  let entry = runtime.getSnapshot().history[0];
  expect((entry as any).deliveryPeers[peerA].copies[groupA].state).toBe('delivered');
  expect((entry as any).deliveryPeers[peerA].copies[groupB].state).toBe('pending');
  expect(entry.deliveryState).toBe('delivered');

  internal.handleRemoteClipAck({
    ...ack(peerA, second, 4, 'receive_disabled:text'),
    groupId: hexBytes(groupB),
  });
  entry = runtime.getSnapshot().history[0];
  expect((entry as any).deliveryPeers[peerA].copies[groupA].state).toBe('delivered');
  expect((entry as any).deliveryPeers[peerA].copies[groupB].state).toBe('rejected');
  expect((entry as any).deliveryPeers[peerA].state).toBe('delivered');
  expect(entry.deliveryState).toBe('delivered');
});

test('outgoing registration creates one in-flight copy per group for a device', () => {
  const runtime = new MobileRuntime();
  const internal = runtime as unknown as {
    history: any[];
    initOutgoingDelivery(
      historyId: string,
      deliveries: {
        eventId: string;
        peerId: string;
        groupId?: string;
      }[],
      initialState?: 'pending' | 'sending',
    ): void;
  };
  const primary = 'aa'.repeat(16);
  const peer = '11'.repeat(16);
  const groupA = 'd1'.repeat(16);
  const groupB = 'd2'.repeat(16);
  internal.history = [{ id: primary, direction: 'out', kind: 'text', text: 'two groups', atMs: Date.now() }];
  internal.initOutgoingDelivery(
    primary,
    [
      { eventId: primary, peerId: peer, groupId: groupA },
      { eventId: primary, peerId: peer, groupId: groupB },
    ],
    'sending',
  );

  const entry = runtime.getSnapshot().history[0] as any;
  expect(Object.keys(entry.deliveryPeers[peer].copies).sort()).toEqual([groupA, groupB].sort());
  expect(entry.deliveryPeers[peer].copies[groupA].state).toBe('sending');
  expect(entry.deliveryPeers[peer].copies[groupB].state).toBe('sending');
  expect(entry.deliveryState).toBe('sending');
});

test('an extra-group ack that beats its delivery registration is replayed after it', () => {
  const runtime = new MobileRuntime();
  const internal = runtime as unknown as {
    history: any[];
    handleRemoteClipAck(record: any): void;
    initOutgoingDelivery(
      historyId: string,
      deliveries: {
        eventId: string;
        peerId: string;
        groupId?: string;
      }[],
      initialState?: 'pending' | 'sending',
    ): void;
  };
  const primary = 'aa'.repeat(16);
  const peerA = '11'.repeat(16);
  const peerB = '22'.repeat(16);
  const groupA = 'd1'.repeat(16);
  const groupB = 'd2'.repeat(16);
  internal.history = [
    {
      id: primary,
      direction: 'out',
      kind: 'text',
      text: 'two groups',
      atMs: Date.now(),
      deliveryState: 'sending',
      deliveryPeers: {
        [peerA]: { state: 'delivered', copies: { [groupA]: { state: 'delivered' } } },
      },
    },
  ];

  // The extra group's ClipAck arrives after the primary-group send appended
  // the event but before its own recipient/copy was registered.
  internal.handleRemoteClipAck({ ...ack(peerB, primary, 0), groupId: hexBytes(groupB) });
  expect(internal.history[0].deliveryPeers[peerB]).toBeUndefined();

  internal.initOutgoingDelivery(primary, [{ eventId: primary, peerId: peerB, groupId: groupB }], 'sending');
  const entry = runtime.getSnapshot().history[0] as any;
  expect(entry.deliveryPeers[peerB].state).toBe('delivered');
  expect(entry.deliveryPeers[peerB].copies[groupB].state).toBe('delivered');
  expect(entry.deliveryState).toBe('delivered');
});

test('a group ack creates its copy when a peer has only an aggregate state', () => {
  const runtime = new MobileRuntime();
  const internal = runtime as unknown as {
    history: any[];
    handleRemoteClipAck(record: any): void;
    initOutgoingDelivery(
      historyId: string,
      deliveries: {
        eventId: string;
        peerId: string;
        groupId?: string;
      }[],
      initialState?: 'pending' | 'sending',
    ): void;
  };
  const primary = 'aa'.repeat(16);
  const peer = '22'.repeat(16);
  const group = 'd3'.repeat(16);
  internal.history = [
    {
      id: primary,
      direction: 'out',
      kind: 'text',
      text: 'legacy peer',
      atMs: Date.now(),
      deliveryState: 'pending',
      // An aggregate-only row from an older send path has no per-group copies.
      deliveryPeers: { [peer]: { state: 'pending' } },
    },
  ];

  internal.handleRemoteClipAck({ ...ack(peer, primary, 0), groupId: hexBytes(group) });
  let entry = runtime.getSnapshot().history[0] as any;
  expect(entry.deliveryPeers[peer].copies[group].state).toBe('delivered');
  expect(entry.deliveryPeers[peer].state).toBe('delivered');

  // Registering the delivery afterwards must preserve the received ack.
  internal.initOutgoingDelivery(primary, [{ eventId: primary, peerId: peer, groupId: group }], 'sending');
  entry = runtime.getSnapshot().history[0] as any;
  expect(entry.deliveryPeers[peer].copies[group].state).toBe('delivered');
  expect(entry.deliveryState).toBe('delivered');
});

test('an ack for a history row without deliveryPeers survives later registration', () => {
  const runtime = new MobileRuntime();
  const internal = runtime as unknown as {
    history: any[];
    handleRemoteClipAck(record: any): void;
    initOutgoingDelivery(
      historyId: string,
      deliveries: {
        eventId: string;
        peerId: string;
        groupId?: string;
      }[],
      initialState?: 'pending' | 'sending',
    ): void;
  };
  const primary = 'aa'.repeat(16);
  const peer = '22'.repeat(16);
  const group = 'd5'.repeat(16);
  internal.history = [
    {
      id: primary,
      direction: 'out',
      kind: 'text',
      text: 'locally stored',
      atMs: Date.now(),
      deliveryState: 'pending',
    },
  ];

  internal.handleRemoteClipAck({ ...ack(peer, primary, 0), groupId: hexBytes(group) });
  let entry = runtime.getSnapshot().history[0] as any;
  expect(entry.deliveryPeers[peer].copies[group].state).toBe('delivered');
  expect(entry.deliveryState).toBe('delivered');

  internal.initOutgoingDelivery(primary, [{ eventId: primary, peerId: peer, groupId: group }], 'sending');
  entry = runtime.getSnapshot().history[0] as any;
  expect(entry.deliveryPeers[peer].copies[group].state).toBe('delivered');
  expect(entry.deliveryState).toBe('delivered');
});

test('early ClipAcks survive a runtime reload', async () => {
  await AsyncStorage.clear();
  const primary = 'aa'.repeat(16);
  const peer = '22'.repeat(16);
  const group = 'd4'.repeat(16);

  const first = new MobileRuntime() as unknown as {
    handleRemoteClipAck(record: any): void;
    persistDeferredClipAcks(): Promise<void>;
  };
  // The send has not appended the history row yet, so the ack is deferred.
  first.handleRemoteClipAck({ ...ack(peer, primary, 0), groupId: hexBytes(group) });
  await first.persistDeferredClipAcks();

  const second = new MobileRuntime() as unknown as {
    history: any[];
    restoreDeferredClipAcks(): Promise<void>;
    flushDeferredClipAcks(): void;
  };
  second.history = [
    {
      id: primary,
      direction: 'out',
      kind: 'text',
      text: 'after reload',
      atMs: Date.now(),
      deliveryState: 'sending',
      deliveryPeers: { [peer]: { state: 'sending', copies: { [group]: { state: 'sending' } } } },
    },
  ];
  await second.restoreDeferredClipAcks();
  second.flushDeferredClipAcks();
  const entry = (second as unknown as MobileRuntime).getSnapshot().history[0] as any;
  expect(entry.deliveryPeers[peer].copies[group].state).toBe('delivered');
  expect(entry.deliveryState).toBe('delivered');
});

test('an expired group copy does not hide another group that delivered', () => {
  const { runtime, internal, peerA, primary, second } = setup();
  const groupA = 'e1'.repeat(16);
  const groupB = 'e2'.repeat(16);
  internal.history = [
    {
      id: primary,
      direction: 'out',
      kind: 'text',
      text: 'two groups',
      atMs: Date.now(),
      originId: primary,
      deliveryState: 'pending',
      deliveryPeers: {
        [peerA]: {
          state: 'pending',
          copies: {
            [groupA]: { state: 'pending' },
            [groupB]: { state: 'pending' },
          },
        },
      },
      deliveryEventPeers: { [second]: peerA },
    },
  ];
  const privateRuntime = runtime as unknown as {
    pendingLocalText: any[];
    expirePendingLocalOutbox(now: number): void;
  };
  privateRuntime.pendingLocalText = [
    {
      id: 'a',
      groupId: groupA,
      eventId: primary,
      originId: primary,
      seq: 1,
      text: 'two groups',
      createdAtMs: 1,
      expiresAtMs: 0,
    },
    {
      id: 'b',
      groupId: groupB,
      eventId: primary,
      originId: primary,
      seq: 1,
      text: 'two groups',
      createdAtMs: 1,
      expiresAtMs: Date.now() + 60_000,
    },
  ];

  internal.handleRemoteClipAck({ ...ack(peerA, second, 0), groupId: hexBytes(groupB) });
  let entry = runtime.getSnapshot().history[0] as any;
  expect(entry.deliveryPeers[peerA].copies[groupB].state).toBe('delivered');
  expect(entry.deliveryState).toBe('delivered');

  privateRuntime.expirePendingLocalOutbox(Date.now());
  entry = runtime.getSnapshot().history[0] as any;
  expect(entry.deliveryPeers[peerA].copies[groupA].state).toBe('expired');
  expect(entry.deliveryPeers[peerA].copies[groupB].state).toBe('delivered');
  expect(entry.deliveryState).toBe('delivered');
  expect(privateRuntime.pendingLocalText).toHaveLength(1);
});

test('all expired group copies aggregate to expired', () => {
  const { runtime, internal, peerA, primary } = setup();
  const groupA = 'f1'.repeat(16);
  const groupB = 'f2'.repeat(16);
  internal.history = [
    {
      id: primary,
      direction: 'out',
      kind: 'text',
      text: 'all expired',
      atMs: Date.now(),
      originId: primary,
      deliveryState: 'pending',
      deliveryPeers: {
        [peerA]: {
          state: 'pending',
          copies: {
            [groupA]: { state: 'pending' },
            [groupB]: { state: 'pending' },
          },
        },
      },
    },
  ];
  const privateRuntime = runtime as unknown as {
    pendingLocalText: any[];
    expirePendingLocalOutbox(now: number): void;
  };
  privateRuntime.pendingLocalText = [groupA, groupB].map((groupId, i) => ({
    id: String(i),
    groupId,
    eventId: primary,
    originId: primary,
    seq: 1,
    text: 'all expired',
    createdAtMs: 1,
    expiresAtMs: 0,
  }));

  privateRuntime.expirePendingLocalOutbox(Date.now());
  const entry = runtime.getSnapshot().history[0] as any;
  expect(entry.deliveryPeers[peerA].copies[groupA].state).toBe('expired');
  expect(entry.deliveryPeers[peerA].copies[groupB].state).toBe('expired');
  expect(entry.deliveryState).toBe('expired');
  expect(privateRuntime.pendingLocalText).toHaveLength(0);
});
