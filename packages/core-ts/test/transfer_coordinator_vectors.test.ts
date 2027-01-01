import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  aggregateTargetOutcomes,
  applyTargetEvent,
  chooseTargetRoute,
  nextRetryDelayMs,
  type TargetEvent,
  type TargetPolicy,
  type TargetRouteState,
  type TargetState,
  type TargetRoute,
} from '../src/transfer_coordinator';

// Behavioural contract vectors shared with core/transfer (Go). Both reducers
// must consume the very same JSON, not only agree on struct field names.
const vectorUrl = new URL('../../../tests/vectors/target-coordinator-01.json', import.meta.url);

interface VectorState {
  state: string;
  retry_count: number;
  retry_budget: number;
  route: string;
  route_epoch: number;
  next_try_ms: number;
  last_error: string;
  reason: string;
  last_progress_at_ms: number;
}

interface VectorEvent {
  type: string;
  route?: string;
  route_epoch?: number;
  now_ms: number;
  reason?: string;
  shared_group?: boolean;
}

interface VectorFile {
  policy: { retry_budget: number; backoff_ms: number[] };
  backoff_cases: Array<{ n: number; ms: number }>;
  routes: Array<{ shared_group: boolean; lan_direct: boolean; lan_discoverable: boolean; hub: boolean; route: string }>;
  aggregation: Array<{ outcomes: Array<{ state: string; reason?: string }>; state: string; reason: string }>;
  scenarios: Array<{
    name: string;
    initial: VectorState;
    events: VectorEvent[];
    actions: string[];
    expect: VectorState;
  }>;
}

const vectors = JSON.parse(readFileSync(fileURLToPath(vectorUrl), 'utf8')) as VectorFile;

function toCamel(v: VectorState): TargetRouteState {
  return {
    state: v.state as TargetState,
    retryCount: v.retry_count,
    retryBudget: v.retry_budget,
    route: v.route as TargetRoute,
    routeEpoch: v.route_epoch,
    nextTryMs: v.next_try_ms,
    lastError: v.last_error,
    reason: v.reason,
    lastProgressAtMs: v.last_progress_at_ms,
  };
}

function toSnake(s: TargetRouteState): VectorState {
  return {
    state: s.state,
    retry_count: s.retryCount,
    retry_budget: s.retryBudget,
    route: s.route,
    route_epoch: s.routeEpoch,
    next_try_ms: s.nextTryMs,
    last_error: s.lastError ?? '',
    reason: s.reason ?? '',
    last_progress_at_ms: s.lastProgressAtMs ?? 0,
  };
}

const policy: TargetPolicy = {
  retryBudget: vectors.policy.retry_budget,
  backoffMs: vectors.policy.backoff_ms,
};

describe('shared target coordinator vectors', () => {
  it('computes the shared retry backoff', () => {
    for (const c of vectors.backoff_cases) {
      expect(nextRetryDelayMs(policy, c.n)).toBe(c.ms);
    }
  });

  it('chooses the LAN-first route for the same inputs', () => {
    for (const r of vectors.routes) {
      expect(chooseTargetRoute(r.shared_group, r.lan_direct, r.lan_discoverable, r.hub)).toBe(r.route);
    }
  });

  it('aggregates with failed > declined > cancelled > rejected > delivered', () => {
    for (const a of vectors.aggregation) {
      const got = aggregateTargetOutcomes(a.outcomes.map((o) => ({ state: o.state as TargetState, reason: o.reason })));
      expect(got).toEqual({ state: a.state, reason: a.reason });
    }
  });

  it('applies every shared target event scenario', () => {
    for (const scenario of vectors.scenarios) {
      let target = toCamel(scenario.initial);
      scenario.events.forEach((ev, i) => {
        const reduced = applyTargetEvent(
          target,
          {
            type: ev.type as TargetEvent['type'],
            route: ev.route as TargetRoute,
            routeEpoch: ev.route_epoch,
            nowMs: ev.now_ms,
            reason: ev.reason,
            sharedGroup: ev.shared_group,
          },
          policy,
        );
        target = reduced.target;
        expect(reduced.action, `${scenario.name} event ${i} (${ev.type})`).toBe(scenario.actions[i]);
      });
      expect(toSnake(target), scenario.name).toEqual(scenario.expect);
    }
  });
});
