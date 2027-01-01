/** Peer address origins in the protocol's preference order (protocol.md §2.1). */
export type AddressOrigin = 'lan' | 'direct' | 'relay';

export const ADDRESS_ORIGIN_ORDER: readonly AddressOrigin[] = ['lan', 'direct', 'relay'];
export const DEFAULT_ADDRESS_TIMEOUT_MS = 2000;

export interface AddressCandidate {
  origin: AddressOrigin;
  /** Consumer-defined endpoint or address hint; the selector never parses it. */
  endpoint: string;
}

export interface AddressAttempt {
  origin: AddressOrigin;
  endpoint: string;
  error: string;
}

export interface AddressSelection<T> {
  value: T;
  origin: AddressOrigin;
  endpoint: string;
  attempts: AddressAttempt[];
}

export interface SelectAddressOptions<T> {
  /** Previously successful origin, if any. It is tried first. */
  preferred?: AddressOrigin;
  /** Per-candidate timeout; defaults to the protocol's 2 s. */
  timeoutMs?: number;
  /**
   * Optional whole-selection budget. Each candidate gets at most the time
   * that remains, so a black-holed candidate list cannot add up multiplicatively
   * (the LAN discovery+connection budget is 2 s in total).
   */
  totalTimeoutMs?: number;
  tryCandidate: (candidate: AddressCandidate, timeoutMs: number) => Promise<T>;
  /** Called after a candidate succeeds; callers persist this as last-good origin. */
  onSelected?: (candidate: AddressCandidate) => void;
  onAttemptFailed?: (attempt: AddressAttempt) => void;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, what: string): Promise<T> {
  if (!(timeoutMs > 0)) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`addressing: timeout after ${timeoutMs} ms (${what})`)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export function orderAddressCandidates(
  candidates: readonly AddressCandidate[],
  preferred?: AddressOrigin,
): AddressCandidate[] {
  const ordered: AddressCandidate[] = [];
  if (preferred) {
    for (const candidate of candidates) if (candidate.origin === preferred) ordered.push(candidate);
  }
  for (const origin of ADDRESS_ORIGIN_ORDER) {
    for (const candidate of candidates) {
      if (candidate.origin === origin && candidate.origin !== preferred) ordered.push(candidate);
    }
  }
  return ordered;
}

/**
 * Try LAN, direct (user overlay), then NAS relay; within one device, try the
 * last successful origin first (after which normal preference order resumes).
 * Each candidate gets its own 2 s budget so a black-holed LAN address cannot
 * consume the relay fallback's time.
 */
export async function selectAddress<T>(
  candidates: readonly AddressCandidate[],
  options: SelectAddressOptions<T>,
): Promise<AddressSelection<T>> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_ADDRESS_TIMEOUT_MS;
  const ordered = orderAddressCandidates(candidates, options.preferred);
  const attempts: AddressAttempt[] = [];
  const startedAt = Date.now();
  for (const candidate of ordered) {
    let candidateTimeoutMs = timeoutMs;
    if (options.totalTimeoutMs && options.totalTimeoutMs > 0) {
      const remaining = options.totalTimeoutMs - (Date.now() - startedAt);
      if (remaining <= 0) {
        attempts.push({
          origin: candidate.origin,
          endpoint: candidate.endpoint,
          error: `addressing: total timeout after ${options.totalTimeoutMs} ms`,
        });
        continue;
      }
      candidateTimeoutMs = Math.min(timeoutMs, remaining);
    }
    try {
      const value = await withTimeout(
        options.tryCandidate(candidate, candidateTimeoutMs),
        candidateTimeoutMs,
        candidate.origin,
      );
      options.onSelected?.(candidate);
      return { value, origin: candidate.origin, endpoint: candidate.endpoint, attempts };
    } catch (err) {
      const attempt: AddressAttempt = {
        origin: candidate.origin,
        endpoint: candidate.endpoint,
        error: err instanceof Error ? err.message : String(err),
      };
      attempts.push(attempt);
      options.onAttemptFailed?.(attempt);
    }
  }
  throw new Error(
    `addressing: all candidates failed${attempts.length ? ` (${attempts.map((a) => `${a.origin}: ${a.error}`).join('; ')})` : ''}`,
  );
}
