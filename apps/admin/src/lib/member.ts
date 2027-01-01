import type { DeviceIdentity, KeyEntry, PairingJoinResult } from '@necto/core-ts';
import { decodePairWrap, encodeKeyMaterial, openPairWrap, validateIdentity } from '@necto/core-ts';

export const MEMBER_DB_NAME = 'necto.admin.member.v1';
const MEMBER_STORE = 'member';
const MEMBER_KEY = 'current';

export interface StoredHubBinding {
  url: string;
  deviceId: Uint8Array;
  ed25519Public: Uint8Array;
  groupId: Uint8Array;
}

/** Encrypted wrap_C + inviter identity needed to re-open it after reload. */
export interface StoredKeyWrap {
  wrapC: Uint8Array;
  peerDeviceId: Uint8Array;
  peerX25519Public: Uint8Array;
}

/**
 * Local browser member state. Only the identity private keys and the wrapped
 * key material (wrap_C) are stored; decrypted group_key values stay in memory.
 */
export interface StoredMemberState {
  version: 1;
  identity: DeviceIdentity;
  keyWrap: StoredKeyWrap;
  hub: StoredHubBinding;
  nextSeq: number;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('无法读取浏览器保存的成员信息。'));
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('当前浏览器不支持保存成员信息，请更换浏览器或关闭隐私模式。'));
      return;
    }
    const request = indexedDB.open(MEMBER_DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(MEMBER_STORE)) db.createObjectStore(MEMBER_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('无法打开浏览器中的成员数据。'));
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T> | Promise<T>,
): Promise<T> {
  const db = await openDatabase();
  try {
    const tx = db.transaction(MEMBER_STORE, mode);
    const store = tx.objectStore(MEMBER_STORE);
    const pending = fn(store);
    const value: T = pending instanceof Promise ? await pending : await requestResult(pending);
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('读写浏览器中的成员数据失败。'));
      tx.onabort = () => reject(tx.error ?? new Error('读写浏览器中的成员数据被中断。'));
    });
    return value;
  } finally {
    db.close();
  }
}

function storedBytes(value: unknown): Uint8Array | null {
  if (!ArrayBuffer.isView(value) || (value as Uint8Array).BYTES_PER_ELEMENT !== 1) return null;
  return Uint8Array.from(value as Uint8Array);
}

/** Decrypt the stored wrap_C with the browser X25519 private key. */
export function unlockStoredMemberKeys(state: StoredMemberState): KeyEntry[] {
  const wrap = decodePairWrap(state.keyWrap.wrapC);
  return openPairWrap(
    wrap,
    state.hub.groupId,
    state.identity.deviceId,
    state.keyWrap.peerDeviceId,
    state.identity.x25519Private,
    state.keyWrap.peerX25519Public,
  );
}

/** Validate and copy bytes back into this realm. IndexedDB (and fake-indexeddb
 * under jsdom) may return cross-realm Uint8Array instances, which CBOR's
 * instanceof checks correctly reject. */
export function normalizeMemberState(value: unknown): StoredMemberState | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Partial<StoredMemberState>;
  if (v.version !== 1 || typeof v.nextSeq !== 'number' || !Number.isSafeInteger(v.nextSeq) || v.nextSeq < 0)
    return null;
  if (
    !v.identity ||
    typeof v.identity !== 'object' ||
    !v.hub ||
    typeof v.hub !== 'object' ||
    !v.keyWrap ||
    typeof v.keyWrap !== 'object'
  )
    return null;
  if (typeof v.hub.url !== 'string' || !v.hub.url) return null;
  const identity = v.identity as DeviceIdentity;
  const deviceId = storedBytes(identity.deviceId);
  const ed25519Seed = storedBytes(identity.ed25519Seed);
  const ed25519Public = storedBytes(identity.ed25519Public);
  const x25519Private = storedBytes(identity.x25519Private);
  const x25519Public = storedBytes(identity.x25519Public);
  if (!deviceId || !ed25519Seed || !ed25519Public || !x25519Private || !x25519Public) return null;

  const wrapC = storedBytes(v.keyWrap.wrapC);
  const peerDeviceId = storedBytes(v.keyWrap.peerDeviceId);
  const peerX25519Public = storedBytes(v.keyWrap.peerX25519Public);
  const hubDeviceId = storedBytes(v.hub.deviceId);
  const hubEd = storedBytes(v.hub.ed25519Public);
  const groupId = storedBytes(v.hub.groupId);
  if (!wrapC || !peerDeviceId || !peerX25519Public || !hubDeviceId || !hubEd || !groupId) return null;
  if (
    peerDeviceId.length !== 16 ||
    peerX25519Public.length !== 32 ||
    hubDeviceId.length !== 16 ||
    hubEd.length !== 32 ||
    groupId.length !== 16
  )
    return null;

  const normalized: StoredMemberState = {
    version: 1,
    identity: { deviceId, ed25519Seed, ed25519Public, x25519Private, x25519Public },
    keyWrap: { wrapC, peerDeviceId, peerX25519Public },
    hub: { url: v.hub.url, deviceId: hubDeviceId, ed25519Public: hubEd, groupId },
    nextSeq: v.nextSeq,
  };
  try {
    validateIdentity(normalized.identity);
    encodeKeyMaterial(unlockStoredMemberKeys(normalized));
  } catch {
    return null;
  }
  return normalized;
}

export function isStoredMemberState(value: unknown): value is StoredMemberState {
  return normalizeMemberState(value) !== null;
}

export async function loadMemberState(): Promise<StoredMemberState | null> {
  const value = await withStore('readonly', (store) => requestResult(store.get(MEMBER_KEY)));
  if (value === undefined || value === null) return null;
  return normalizeMemberState(value);
}

export async function saveMemberState(state: StoredMemberState): Promise<void> {
  const normalized = normalizeMemberState(state);
  if (!normalized) throw new Error('浏览器中保存的成员信息无效，请重新配对。');
  await withStore('readwrite', (store) => requestResult(store.put(normalized, MEMBER_KEY)));
}

export async function clearMemberState(): Promise<void> {
  await withStore('readwrite', (store) => requestResult(store.delete(MEMBER_KEY)));
}

/** Convert a successful QR pairing into the encrypted state persisted in IndexedDB. */
export function memberStateFromPairing(
  identity: DeviceIdentity,
  join: PairingJoinResult,
  nextSeq = 1,
): StoredMemberState {
  return {
    version: 1,
    identity,
    keyWrap: {
      wrapC: join.wrapC.slice(),
      peerDeviceId: join.inviterDeviceId.slice(),
      peerX25519Public: join.peerX25519Public.slice(),
    },
    hub: {
      url: join.hub.url,
      deviceId: join.hub.deviceId.slice(),
      ed25519Public: join.hub.ed25519Public.slice(),
      groupId: join.groupId.slice(),
    },
    nextSeq,
  };
}
