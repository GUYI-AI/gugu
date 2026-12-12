import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.useRealTimers();
});

it('does not spend the same refilled GitHub token on concurrent callers', async () => {
  vi.useFakeTimers();
  vi.resetModules();
  const { githubRateLimiter } = await import('./rate-limiter');

  await Promise.all(Array.from({ length: 20 }, () => githubRateLimiter.acquire()));
  const acquired = vi.fn();
  const waiting = Promise.all(Array.from({ length: 3 }, () => githubRateLimiter.acquire().then(acquired)));

  await vi.advanceTimersByTimeAsync(99);
  expect(acquired).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(acquired).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(100);
  expect(acquired).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(100);
  await waiting;
  expect(acquired).toHaveBeenCalledTimes(3);
});
