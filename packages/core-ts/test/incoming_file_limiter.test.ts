import { describe, expect, it } from 'vitest';
import { IncomingFileLimiter } from '../src/device_session';

describe('IncomingFileLimiter', () => {
  it('shares one slot budget across sessions and wakes subscribers on release', () => {
    const limiter = new IncomingFileLimiter(1);
    const a = {};
    const b = {};
    let wakes = 0;
    limiter.subscribe(() => {
      wakes += 1;
    });
    expect(limiter.tryAcquire(a)).toBe(true);
    expect(limiter.tryAcquire(b)).toBe(false);
    limiter.release(a);
    expect(limiter.tryAcquire(b)).toBe(true);
    expect(wakes).toBe(1);
    limiter.setLimit(2);
    expect(limiter.tryAcquire(a)).toBe(true);
    expect(wakes).toBe(2);
  });

  it('treats zero as unlimited', () => {
    const limiter = new IncomingFileLimiter(0);
    expect(limiter.tryAcquire({})).toBe(true);
    expect(limiter.tryAcquire({})).toBe(true);
    expect(limiter.tryAcquire({})).toBe(true);
  });
});
