/**
 * Pure per-target reducer shared contract with core/transfer/coordinator.go.
 * Routing is a target field, never a user-visible state. Terminal states are
 * absorbing: late/duplicate protocol events return the same target unchanged.
 */

export type TargetState = 'pending' | 'sending' | 'delivered' | 'rejected' | 'failed' | 'cancelled';
export type TargetRoute = '' | 'lan' | 'hub';
export type TargetAction = '' | 'send_offer' | 'wait' | 'deactivate';
export type TargetEventType =
  | 'offer_queued'
  | 'file_accept'
  | 'file_reject'
  | 'progress'
  | 'lan_recoverable_failure'
  | 'hub_recoverable_failure'
  | 'hub_offline'
  | 'sliding_ttl_expired'
  | 'delivered'
  | 'permanent_error'
  | 'retry_exhausted'
  | 'cancel';

export interface TargetRouteState {
  state: TargetState;
  retryCount: number;
  retryBudget: number;
  route: TargetRoute;
  routeEpoch: number;
  nextTryMs: number;
  lastError?: string;
  reason?: string;
  lastProgressAtMs?: number;
}

export interface TargetPolicy {
  retryBudget: number;
  backoffMs: number[];
}

export interface TargetEvent {
  type: TargetEventType;
  route?: TargetRoute;
  routeEpoch?: number;
  nowMs?: number;
  reason?: string;
  /** A shared group may fall back to hub; a local-only group may only use LAN. */
  sharedGroup?: boolean;
}

export interface TargetReduction {
  target: TargetRouteState;
  action: TargetAction;
  changed: boolean;
}

export function defaultTargetPolicy(): TargetPolicy {
  return { retryBudget: 5, backoffMs: [2000, 4000, 8000, 16000, 30000] };
}

export function targetStateIsTerminal(state: TargetState): boolean {
  return state === 'delivered' || state === 'rejected' || state === 'failed' || state === 'cancelled';
}

/** LAN-first, and hub only for shared groups. Relay is never LAN. */
export function chooseTargetRoute(
  sharedGroup: boolean,
  lanDirectAvailable: boolean,
  lanDiscoverable: boolean,
  hubAvailable: boolean,
): TargetRoute {
  if (lanDirectAvailable || lanDiscoverable) return 'lan';
  if (sharedGroup && hubAvailable) return 'hub';
  return '';
}

export function nextRetryDelayMs(policy: TargetPolicy, retryNumber: number): number {
  const backoff = policy.backoffMs.length > 0 ? policy.backoffMs : defaultTargetPolicy().backoffMs;
  const n = Math.max(1, Math.min(backoff.length, retryNumber));
  return backoff[n - 1];
}

function copyTarget(target: TargetRouteState): TargetRouteState {
  return {
    ...target,
    retryCount: target.retryCount ?? 0,
    retryBudget: target.retryBudget ?? 5,
    route: target.route ?? '',
    routeEpoch: target.routeEpoch ?? 0,
    nextTryMs: target.nextTryMs ?? 0,
    state: target.state ?? 'pending',
  };
}

function unchanged(target: TargetRouteState): TargetReduction {
  return { target, action: '', changed: false };
}

function reasonOf(value: string | undefined, fallback: string): string {
  const trimmed = (value ?? '').trim();
  return trimmed === '' ? fallback : trimmed;
}

function recoverableFailure(
  target: TargetRouteState,
  event: TargetEvent,
  policy: TargetPolicy,
  now: number,
): TargetReduction {
  target.retryCount += 1;
  target.lastError = reasonOf(event.reason, 'lan_failed');
  if (target.retryBudget === 0 || target.retryCount > target.retryBudget) {
    target.state = 'failed';
    target.reason = 'retry_limit';
    target.nextTryMs = 0;
    return { target, action: 'deactivate', changed: true };
  }
  if (event.sharedGroup) target.route = 'hub';
  target.routeEpoch += 1;
  target.nextTryMs = now + nextRetryDelayMs(policy, target.retryCount);
  target.state = 'sending';
  return { target, action: 'send_offer', changed: true };
}

export function applyTargetEvent(
  input: TargetRouteState,
  event: TargetEvent,
  policy: TargetPolicy = defaultTargetPolicy(),
): TargetReduction {
  const target = copyTarget(input);
  if (targetStateIsTerminal(target.state)) return unchanged(target);
  if (event.routeEpoch !== undefined && event.routeEpoch !== 0 && event.routeEpoch < target.routeEpoch) {
    return unchanged(target);
  }
  const now = event.nowMs ?? Date.now();
  switch (event.type) {
    case 'offer_queued':
      if (target.state !== 'pending' && target.state !== 'sending') return unchanged(target);
      if (event.route !== undefined && event.route !== '') target.route = event.route;
      target.state = 'sending';
      target.routeEpoch += 1;
      target.nextTryMs = 0;
      target.lastError = '';
      target.lastProgressAtMs = now;
      return { target, action: 'send_offer', changed: true };
    case 'file_accept':
      if (target.state !== 'pending' && target.state !== 'sending') return unchanged(target);
      target.state = 'sending';
      target.nextTryMs = 0;
      target.lastError = '';
      target.lastProgressAtMs = now;
      return { target, action: 'send_offer', changed: true };
    case 'file_reject':
      if (target.state !== 'pending' && target.state !== 'sending') return unchanged(target);
      target.state = 'rejected';
      target.reason = reasonOf(event.reason, 'rejected');
      target.lastError = target.reason;
      target.nextTryMs = 0;
      return { target, action: 'deactivate', changed: true };
    case 'progress':
      if (target.state !== 'sending') return unchanged(target);
      if (now > (target.lastProgressAtMs ?? 0)) target.lastProgressAtMs = now;
      target.lastError = '';
      return { target, action: '', changed: true };
    case 'lan_recoverable_failure':
      if (target.state !== 'sending' || target.route !== 'lan') return unchanged(target);
      return recoverableFailure(target, event, policy, now);
    case 'hub_recoverable_failure':
      if ((target.state !== 'sending' && target.state !== 'pending') || target.route !== 'hub') {
        return unchanged(target);
      }
      return recoverableFailure(target, event, policy, now);
    case 'hub_offline':
      if (target.state !== 'sending' && target.state !== 'pending') return unchanged(target);
      target.lastError = reasonOf(event.reason, 'hub_offline');
      // Waiting for hub connectivity never consumes retry budget; the wait is
      // the fixed reconnect tick, matching the desktop hub_offline scheduling.
      target.nextTryMs = now + nextRetryDelayMs(policy, 1);
      return { target, action: 'wait', changed: true };
    case 'sliding_ttl_expired':
      target.state = 'failed';
      target.reason = 'expired';
      target.lastError = 'expired';
      target.nextTryMs = 0;
      return { target, action: 'deactivate', changed: true };
    case 'delivered':
      if (target.state !== 'sending') return unchanged(target);
      target.state = 'delivered';
      target.reason = '';
      target.lastError = '';
      target.nextTryMs = 0;
      target.lastProgressAtMs = now;
      return { target, action: 'deactivate', changed: true };
    case 'permanent_error':
      if (target.state !== 'sending' && target.state !== 'pending') return unchanged(target);
      target.state = 'failed';
      target.reason = reasonOf(event.reason, 'permanent_error');
      target.lastError = target.reason;
      target.nextTryMs = 0;
      return { target, action: 'deactivate', changed: true };
    case 'retry_exhausted':
      target.state = 'failed';
      target.reason = 'retry_limit';
      target.lastError = reasonOf(event.reason, 'retry_limit');
      target.nextTryMs = 0;
      return { target, action: 'deactivate', changed: true };
    case 'cancel':
      if (target.state !== 'pending' && target.state !== 'sending') return unchanged(target);
      target.state = 'cancelled';
      target.reason = reasonOf(event.reason, 'cancelled');
      target.lastError = target.reason;
      target.nextTryMs = 0;
      return { target, action: 'deactivate', changed: true };
    default:
      return unchanged(target);
  }
}

export interface TargetOutcome {
  state: TargetState;
  reason?: string;
}

/**
 * Same terminal precedence as the desktop aggregateFileTargetState and the
 * mobile file-transfer projection: failed > declined > cancelled > rejected
 * > delivered. A declined target is a rejected row whose reason names the
 * decline. Any non-terminal target keeps the copy active (sending).
 */
export function aggregateTargetOutcomes(outcomes: TargetOutcome[]): { state: TargetState; reason: string } {
  if (outcomes.length === 0) throw new Error('transfer: no targets');
  let failed = false,
    declined = false,
    cancelled = false,
    rejected = false;
  let failedReason = '',
    declinedReason = '',
    cancelledReason = '',
    rejectedReason = '';
  for (const outcome of outcomes) {
    switch (outcome.state) {
      case 'pending':
      case 'sending':
        return { state: 'sending', reason: '' };
      case 'delivered':
        break;
      case 'failed':
        if (!failed) {
          failed = true;
          failedReason = outcome.reason ?? '';
        }
        break;
      case 'cancelled':
        if (!cancelled) {
          cancelled = true;
          cancelledReason = outcome.reason ?? '';
        }
        break;
      case 'rejected':
        if ((outcome.reason ?? '').toLowerCase().includes('declin')) {
          if (!declined) {
            declined = true;
            declinedReason = outcome.reason ?? '';
          }
        } else if (!rejected) {
          rejected = true;
          rejectedReason = outcome.reason ?? '';
        }
        break;
      default:
        throw new Error(`transfer: unknown target state ${String(outcome.state)}`);
    }
  }
  if (failed) return { state: 'failed', reason: failedReason };
  if (declined) return { state: 'rejected', reason: declinedReason };
  if (cancelled) return { state: 'cancelled', reason: cancelledReason };
  if (rejected) return { state: 'rejected', reason: rejectedReason };
  return { state: 'delivered', reason: '' };
}

/** Reason-less shorthand for the same precedence. */
export function aggregateTargetState(states: TargetState[]): TargetState {
  return aggregateTargetOutcomes(states.map((state) => ({ state }))).state;
}
