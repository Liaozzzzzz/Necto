import { asMap, decodeCbor, encodeCbor, getBytes, type CborMap } from "./cbor";

/**
 * Signed body of a local-pair dissolution notice (design appendix A.11).
 *
 * The notice is carried by an ordinary encrypted envelope with body_type
 * MsgRevoke. Both ids are 16-byte binary identifiers; the target must match
 * the receiver before any local state is removed.
 */
export interface GroupLeave {
  groupId: Uint8Array;
  targetDevice: Uint8Array;
}

function validateGroupLeave(value: GroupLeave): void {
  if (value.groupId.length !== 16) throw new Error("group_leave: group_id must be 16 bytes");
  if (value.targetDevice.length !== 16) throw new Error("group_leave: target_device must be 16 bytes");
}

export function encodeGroupLeave(value: GroupLeave): Uint8Array {
  validateGroupLeave(value);
  const fields: CborMap = new Map<number, any>([
    [1, value.groupId],
    [2, value.targetDevice],
  ]);
  return encodeCbor(fields);
}

export function decodeGroupLeave(data: Uint8Array): GroupLeave {
  const fields = asMap(decodeCbor(data));
  const value: GroupLeave = {
    groupId: getBytes(fields, 1),
    targetDevice: getBytes(fields, 2),
  };
  validateGroupLeave(value);
  return value;
}
