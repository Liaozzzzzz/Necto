import { describe, expect, it } from 'vitest';
import {
  aggregateTargetOutcomes,
  aggregateTargetState,
  applyTargetEvent,
  chooseTargetRoute,
  defaultTargetPolicy,
  nextRetryDelayMs,
  type TargetRouteState,
} from '../src/transfer_coordinator';

describe('shared target coordinator contract', () => {
  it('chooses LAN first and never sends a local group to hub', () => {
    expect(chooseTargetRoute(true, true, false, true)).toBe('lan');
    expect(chooseTargetRoute(true, false, true, true)).toBe('lan');
    expect(chooseTargetRoute(true, false, false, true)).toBe('hub');
    expect(chooseTargetRoute(false, false, false, true)).toBe('');
  });

  it('falls back mid-transfer with a new epoch and ignores old-route events', () => {
    const policy = defaultTargetPolicy();
    let target: TargetRouteState = {
      state: 'pending',
      retryCount: 0,
      retryBudget: 5,
      route: '',
      routeEpoch: 0,
      nextTryMs: 0,
    };
    target = applyTargetEvent(
      target,
      { type: 'offer_queued', route: 'lan', nowMs: 1000, sharedGroup: true },
      policy,
    ).target;
    expect(target.routeEpoch).toBe(1);
    target = applyTargetEvent(
      target,
      { type: 'file_accept', routeEpoch: 1, nowMs: 1100, sharedGroup: true },
      policy,
    ).target;
    target = applyTargetEvent(
      target,
      { type: 'progress', routeEpoch: 1, nowMs: 1200, sharedGroup: true },
      policy,
    ).target;
    const fallback = applyTargetEvent(
      target,
      {
        type: 'lan_recoverable_failure',
        routeEpoch: 1,
        nowMs: 1300,
        sharedGroup: true,
        reason: 'lan_disconnected',
      },
      policy,
    );
    expect(fallback.action).toBe('send_offer');
    target = fallback.target;
    expect(target.state).toBe('sending');
    expect(target.route).toBe('hub');
    expect(target.routeEpoch).toBe(2);
    expect(target.retryCount).toBe(1);
    expect(target.nextTryMs).toBe(3300);

    expect(applyTargetEvent(target, { type: 'delivered', routeEpoch: 1, nowMs: 1400 }).target).toEqual(target);
    const delivered = applyTargetEvent(target, { type: 'delivered', routeEpoch: 2, nowMs: 1500 });
    expect(delivered.target.state).toBe('delivered');
    expect(delivered.action).toBe('deactivate');
    expect(applyTargetEvent(delivered.target, { type: 'file_accept', routeEpoch: 99, nowMs: 1600 }).target).toEqual(
      delivered.target,
    );
  });

  it('makes rejection, cancellation, expiry and retry exhaustion terminal', () => {
    const policy = defaultTargetPolicy();
    const base: TargetRouteState = {
      state: 'sending',
      retryCount: 0,
      retryBudget: 5,
      route: 'lan',
      routeEpoch: 1,
      nextTryMs: 0,
    };
    for (const event of [
      { type: 'file_reject' as const, reason: 'recipient_declined', nowMs: 1000 },
      { type: 'cancel' as const, reason: 'cancelled', nowMs: 1000 },
      { type: 'sliding_ttl_expired' as const, nowMs: 1000 },
    ]) {
      const result = applyTargetEvent(base, event, policy);
      expect(result.action).toBe('deactivate');
      expect(['delivered', 'rejected', 'failed', 'cancelled']).toContain(result.target.state);
      expect(
        applyTargetEvent(
          result.target,
          {
            type: 'lan_recoverable_failure',
            routeEpoch: result.target.routeEpoch + 1,
            nowMs: 2000,
            sharedGroup: true,
          },
          policy,
        ).target,
      ).toEqual(result.target);
    }
    expect(applyTargetEvent(base, { type: 'sliding_ttl_expired', nowMs: 1000 }, policy).target.reason).toBe('expired');
  });

  it('counts recoverable hub attempts through the same retry reducer', () => {
    const result = applyTargetEvent(
      {
        state: 'sending',
        retryCount: 0,
        retryBudget: 5,
        route: 'hub',
        routeEpoch: 2,
        nextTryMs: 0,
      },
      { type: 'hub_recoverable_failure', reason: 'hub_upload_failed', nowMs: 5000 },
      defaultTargetPolicy(),
    );
    expect(result.target.retryCount).toBe(1);
    expect(result.target.route).toBe('hub');
    expect(result.target.routeEpoch).toBe(3);
    expect(result.target.nextTryMs).toBe(7000);
    expect(result.action).toBe('send_offer');
  });

  it('does not spend retry budget while waiting for hub and uses the shared backoff', () => {
    const policy = defaultTargetPolicy();
    const waiting = applyTargetEvent(
      {
        state: 'sending',
        retryCount: 0,
        retryBudget: 5,
        route: 'hub',
        routeEpoch: 3,
        nextTryMs: 0,
      },
      { type: 'hub_offline', reason: 'offline', nowMs: 5000, sharedGroup: true },
      policy,
    );
    expect(waiting.action).toBe('wait');
    expect(waiting.target.retryCount).toBe(0);
    expect(waiting.target.routeEpoch).toBe(3);
    expect(waiting.target.nextTryMs).toBe(7000);
    expect([1, 2, 3, 4, 5, 6].map((n) => nextRetryDelayMs(policy, n))).toEqual([2000, 4000, 8000, 16000, 30000, 30000]);
  });

  it('aggregates pending/sending above failed > declined > cancelled > rejected > delivered', () => {
    expect(aggregateTargetState(['delivered', 'sending'])).toBe('sending');
    expect(aggregateTargetState(['delivered', 'failed'])).toBe('failed');
    expect(aggregateTargetState(['delivered', 'rejected'])).toBe('rejected');
    expect(aggregateTargetState(['cancelled', 'rejected', 'delivered'])).toBe('cancelled');
    expect(aggregateTargetState(['cancelled', 'delivered'])).toBe('cancelled');
    expect(aggregateTargetState(['delivered'])).toBe('delivered');
    expect(
      aggregateTargetOutcomes([
        { state: 'rejected', reason: 'recipient_declined' },
        { state: 'cancelled', reason: 'cancelled' },
      ]),
    ).toEqual({ state: 'rejected', reason: 'recipient_declined' });
    expect(
      aggregateTargetOutcomes([
        { state: 'cancelled', reason: 'cancelled' },
        { state: 'rejected', reason: 'too_large' },
      ]),
    ).toEqual({ state: 'cancelled', reason: 'cancelled' });
    expect(
      aggregateTargetOutcomes([
        { state: 'failed', reason: 'checksum' },
        { state: 'rejected', reason: 'recipient_declined' },
      ]),
    ).toEqual({ state: 'failed', reason: 'checksum' });
  });
});
