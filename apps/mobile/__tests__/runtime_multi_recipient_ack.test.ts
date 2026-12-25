import {MobileRuntime} from '@/services/runtime';

function hexBytes(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g)!.map(part => Number.parseInt(part, 16)));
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
  internal.history = [{
    id: primary, direction: 'out', kind: 'text', text: 'hello', atMs: Date.now(),
    deliveryState: 'pending',
    deliveryPeers: {[peerA]: {state: 'pending'}, [peerB]: {state: 'pending'}},
    deliveryEventPeers: {[second]: peerB},
  }];
  return {runtime, internal, peerA, peerB, primary, second};
}

function ack(senderHex: string, eventHex: string, result: number, reason?: string) {
  return {
    sender: hexBytes(senderHex), eventId: hexBytes(eventHex), seq: 1,
    result, reason, appliedAtMs: Date.now(),
  };
}

test('per-recipient acks do not overwrite each other or accept unknown senders', () => {
  const {runtime, internal, peerA, peerB, primary, second} = setup();
  internal.handleRemoteClipAck(ack(peerA, primary, 0));
  let entry = runtime.getSnapshot().history[0];
  expect(entry.deliveryState).toBe('pending');
  expect((entry as any).deliveryPeers[peerA].state).toBe('delivered');

  // A LAN fan-out recipient has its own event id; a rejection is not lost.
  internal.handleRemoteClipAck(ack(peerB, second, 4, 'receive_disabled:image'));
  entry = runtime.getSnapshot().history[0];
  expect(entry.deliveryState).toBe('rejected');
  expect(entry.deliveryReason).toBe('receive_disabled:image');
  expect((entry as any).deliveryPeers[peerB].state).toBe('rejected');

  // An unrelated group member cannot settle another recipient's row.
  internal.handleRemoteClipAck(ack('33'.repeat(16), second, 0));
  entry = runtime.getSnapshot().history[0];
  expect((entry as any).deliveryPeers[peerB].state).toBe('rejected');
});

test('one rejected recipient keeps the device pending while another copy is outstanding', () => {
  const {runtime, internal, peerA, peerB, primary} = setup();
  const peerC = '33'.repeat(16);
  internal.history[0].deliveryPeers[peerC] = {state: 'pending'};
  internal.handleRemoteClipAck(ack(peerA, primary, 4, 'receive_disabled:text'));
  const entry = runtime.getSnapshot().history[0];
  expect((entry as any).deliveryPeers[peerA].state).toBe('rejected');
  expect((entry as any).deliveryPeers[peerB].state).toBe('pending');
  expect(entry.deliveryState).toBe('pending');
});
