import { OutgoingFileLimiter } from '@/services/runtime';

test('outgoing limiter bounds concurrent work and wakes waiters on release', async () => {
  const limiter = new OutgoingFileLimiter(2);
  let active = 0;
  let peak = 0;
  const work = async () => {
    await limiter.acquire();
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    limiter.release();
  };
  await Promise.all(Array.from({ length: 6 }, () => work()));
  expect(peak).toBe(2);
});

test('zero outgoing limit means unlimited', async () => {
  const limiter = new OutgoingFileLimiter(0);
  let active = 0;
  let peak = 0;
  const work = async () => {
    await limiter.acquire();
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    limiter.release();
  };
  await Promise.all(Array.from({ length: 4 }, () => work()));
  expect(peak).toBe(4);
});
