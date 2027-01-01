import { asBytes, asMap, decodeCbor, encodeCbor, getBytes, getUint, type CborMap, type CborValue } from './cbor';

/** MsgItemState op values. read is reserved by the protocol. */
export const ItemStateOp = {
  Pin: 0,
  Unpin: 1,
  Read: 2,
  Delete: 3,
} as const;

export class ItemStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ItemStateError';
  }
}

export interface ItemState {
  originId: Uint8Array;
  originDevice?: Uint8Array;
  op: number;
  lamport: number | bigint;
  actor: Uint8Array;
  actionId: Uint8Array;
}

export function validateItemState(m: ItemState): void {
  if (m.originId.length !== 16) throw new ItemStateError('itemstate: origin_id must be 16 bytes');
  if (m.actionId.length !== 16) throw new ItemStateError('itemstate: action_id must be 16 bytes');
  if (m.actor.length !== 0 && m.actor.length !== 16) throw new ItemStateError('itemstate: actor must be 16 bytes');
  if (m.originDevice && m.originDevice.length !== 0 && m.originDevice.length !== 16) {
    throw new ItemStateError('itemstate: origin_device must be 16 bytes');
  }
  if (
    m.op !== ItemStateOp.Pin &&
    m.op !== ItemStateOp.Unpin &&
    m.op !== ItemStateOp.Read &&
    m.op !== ItemStateOp.Delete
  ) {
    throw new ItemStateError('itemstate: unknown op');
  }
}

export function encodeItemState(m: ItemState): Uint8Array {
  validateItemState(m);
  const map: CborMap = new Map<number, CborValue>([
    [1, m.originId],
    [2, m.op],
    [3, m.lamport],
    [4, m.actor],
    [5, m.actionId],
  ]);
  if (m.originDevice && m.originDevice.length > 0) map.set(6, m.originDevice);
  return encodeCbor(map);
}

export function decodeItemState(data: Uint8Array): ItemState {
  const map = asMap(decodeCbor(data));
  const rawOriginDevice = map.get(6);
  const originDevice = rawOriginDevice === undefined || rawOriginDevice === null ? undefined : asBytes(rawOriginDevice);
  const m: ItemState = {
    originId: getBytes(map, 1),
    op: getUint(map, 2),
    lamport: getUint(map, 3),
    actor: getBytes(map, 4),
    actionId: getBytes(map, 5),
    originDevice,
  };
  validateItemState(m);
  return m;
}
