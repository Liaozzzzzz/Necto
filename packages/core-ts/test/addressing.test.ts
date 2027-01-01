import { describe, expect, it } from 'vitest';
import { DEFAULT_ADDRESS_TIMEOUT_MS, orderAddressCandidates, selectAddress, type AddressCandidate } from '../src';

const candidates: AddressCandidate[] = [
  { origin: 'relay', endpoint: 'nas:4433' },
  { origin: 'direct', endpoint: 'overlay:4433' },
  { origin: 'lan', endpoint: '192.0.2.5:4433' },
];

describe('three-state addressing', () => {
  it('orders lan -> direct -> relay and tries the remembered origin first', () => {
    expect(orderAddressCandidates(candidates).map((c) => c.origin)).toEqual(['lan', 'direct', 'relay']);
    expect(orderAddressCandidates(candidates, 'relay').map((c) => c.origin)).toEqual(['relay', 'lan', 'direct']);
    expect(orderAddressCandidates(candidates, 'direct').map((c) => c.origin)).toEqual(['direct', 'lan', 'relay']);
  });

  it('falls through a failing origin and remembers the one that worked', async () => {
    const seen: string[] = [];
    let remembered: string | undefined;
    const selected = await selectAddress([candidates[1], candidates[0]], {
      tryCandidate: async (candidate) => {
        seen.push(candidate.origin);
        if (candidate.origin === 'direct') throw new Error('overlay unreachable');
        return candidate.endpoint;
      },
      onSelected: (candidate) => {
        remembered = candidate.origin;
      },
    });
    expect(seen).toEqual(['direct', 'relay']);
    expect(selected.origin).toBe('relay');
    await expect(
      selectAddress(candidates, {
        tryCandidate: async (candidate) => {
          seen.push(candidate.origin);
          if (candidate.origin === 'lan') throw new Error('multicast blocked');
          return candidate.endpoint;
        },
        onSelected: (candidate) => {
          remembered = candidate.origin;
        },
      }),
    ).resolves.toMatchObject({ origin: 'direct', endpoint: 'overlay:4433' });
    expect(seen).toEqual(['direct', 'relay', 'lan', 'direct']);
    expect(remembered).toBe('direct');
  });

  it('uses the remembered relay origin first on a later attempt', async () => {
    const seen: string[] = [];
    const selected = await selectAddress(candidates, {
      preferred: 'relay',
      tryCandidate: async (candidate) => {
        seen.push(candidate.origin);
        return candidate.endpoint;
      },
    });
    expect(selected.origin).toBe('relay');
    expect(seen).toEqual(['relay']);
  });

  it('bounds each candidate with the 2 s timeout and exposes attempts', async () => {
    expect(DEFAULT_ADDRESS_TIMEOUT_MS).toBe(2000);
    const attempts: string[] = [];
    await expect(
      selectAddress([candidates[0]], {
        timeoutMs: 5,
        tryCandidate: () => new Promise<void>(() => undefined),
        onAttemptFailed: (attempt) => {
          attempts.push(`${attempt.origin}:${attempt.error}`);
        },
      }),
    ).rejects.toThrow(/all candidates failed/);
    expect(attempts[0]).toMatch(/^relay:addressing: timeout/);
  });

  it('bounds the whole candidate list with totalTimeoutMs (one shared LAN budget)', async () => {
    const attempts: string[] = [];
    const started = Date.now();
    await expect(
      selectAddress(candidates, {
        timeoutMs: 40,
        totalTimeoutMs: 60,
        tryCandidate: () => new Promise<void>(() => undefined),
        onAttemptFailed: (attempt) => {
          attempts.push(attempt.error);
        },
      }),
    ).rejects.toThrow(/all candidates failed/);
    expect(Date.now() - started).toBeLessThan(60 + 100);
    // The candidates share one 60 ms budget instead of getting 3 x 40 ms.
    expect(attempts.length).toBeGreaterThanOrEqual(1);
  });
});
