import {
  MemberSession,
  generateIdentity,
  joinPairingViaWss,
  type PairingJoinResult,
  type PairingPeerInfo,
} from '@necto/core-ts';
import {
  loadMemberState,
  memberStateFromPairing,
  saveMemberState,
  unlockStoredMemberKeys,
  type StoredMemberState,
} from '@/lib/member';

/** The admin web talks to its own server port; both development proxy and the
 * production same-origin deployment expose /ws/v1 on this origin. */
export function currentAdminHubUrl(): string {
  if (typeof window === 'undefined') return 'ws://127.0.0.1:8080/ws/v1';
  const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${window.location.host}/ws/v1`;
}

export interface UnlockResult {
  state: StoredMemberState;
  session: MemberSession;
  join: PairingJoinResult;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Stable, human-readable name for this browser's member entry. */
export function webMemberDeviceName(): string {
  if (typeof navigator === 'undefined') return '管理台浏览器';
  const ua = navigator.userAgent;
  let browser = '浏览器';
  if (/Edg\//.test(ua)) browser = 'Edge';
  else if (/Firefox\//.test(ua)) browser = 'Firefox';
  else if (/Chrome\//.test(ua)) browser = 'Chrome';
  else if (/Safari\//.test(ua)) browser = 'Safari';
  return `管理台浏览器 · ${browser}`;
}

/** Open a normal member connection from a stored state. The hub must have
 * admitted this browser's device via the inviter's MemberAdmit already. */
export async function connectStoredMember(
  state: StoredMemberState,
  options: { nowMs?: () => number } = {},
): Promise<MemberSession> {
  const keys = unlockStoredMemberKeys(state);
  return MemberSession.connect({
    identity: state.identity,
    hub: {
      url: state.hub.url,
      deviceId: state.hub.deviceId,
      ed25519Public: state.hub.ed25519Public,
      groupId: state.hub.groupId,
    },
    keys,
    nextSeq: state.nextSeq,
    nowMs: options.nowMs,
    deviceName: webMemberDeviceName(),
    platform: 5,
  });
}

async function connectWithAdmissionRetry(
  state: StoredMemberState,
  timeoutMs: number,
  intervalMs: number,
): Promise<MemberSession> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  for (;;) {
    try {
      return await connectStoredMember(state);
    } catch (error) {
      lastError = error;
      if (Date.now() >= deadline) throw lastError;
      await sleep(intervalMs);
    }
  }
}

/**
 * Pair a new browser identity from a necto://pair URI. confirmSAS is called
 * before confirm_C is sent; the UI passes a user-visible Windows prompt.
 */
export async function unlockWithPairingUri(
  uri: string,
  options: {
    hubUrl?: string;
    timeoutMs?: number;
    intervalMs?: number;
    confirmSAS?: (sas: string, peer: PairingPeerInfo) => boolean | Promise<boolean>;
    nowMs?: number;
  } = {},
): Promise<UnlockResult> {
  const identity = generateIdentity();
  const join = await joinPairingViaWss(uri, identity, {
    hubUrl: options.hubUrl ?? currentAdminHubUrl(),
    nowMs: options.nowMs,
    confirmSAS: options.confirmSAS,
    timeoutMs: options.timeoutMs,
  });
  const state = memberStateFromPairing(identity, join, 1);
  await saveMemberState(state);
  // The inviter's trusted device sends MemberAdmit asynchronously after
  // PairConfirm; retry briefly until the hub starts accepting the member.
  const session = await connectWithAdmissionRetry(state, options.timeoutMs ?? 15_000, options.intervalMs ?? 750);
  return { state, session, join };
}

/** Reconnect a previously paired browser after reload, decrypting wrap_C with
 * the browser's X25519 private key only in memory. */
export async function resumeStoredMember(
  options: { nowMs?: () => number } = {},
): Promise<{ state: StoredMemberState; session: MemberSession } | null> {
  const state = await loadMemberState();
  if (!state) return null;
  const session = await connectStoredMember(state, options);
  return { state, session };
}

export async function persistMemberSequence(state: StoredMemberState, nextSeq: number): Promise<StoredMemberState> {
  const next: StoredMemberState = { ...state, nextSeq };
  await saveMemberState(next);
  return next;
}

export { loadMemberState };
