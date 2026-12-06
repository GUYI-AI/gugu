import { getEventListeners } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { withRetry } from './retry';

vi.mock('./logger', () => ({ log: { warn: vi.fn() } }));

afterEach(() => {
  vi.useRealTimers();
});

it('removes a completed backoff listener from a reused sync signal', async () => {
  vi.useFakeTimers();
  const { signal } = new AbortController();
  const request = vi.fn().mockRejectedValueOnce(new Error('temporary')).mockResolvedValueOnce('result');
  const result = withRetry(request, { signal });

  await vi.advanceTimersByTimeAsync(0);
  expect(getEventListeners(signal, 'abort')).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1_000);

  await expect(result).resolves.toBe('result');
  expect(getEventListeners(signal, 'abort')).toHaveLength(0);
});

it('cancels a pending backoff without making another request', async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const error = new Error('temporary');
  const request = vi.fn().mockRejectedValue(error);
  const result = expect(withRetry(request, { signal: controller.signal })).rejects.toBe(error);

  await vi.advanceTimersByTimeAsync(0);
  controller.abort();
  await result;
  await vi.runAllTimersAsync();

  expect(request).toHaveBeenCalledTimes(1);
  expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
});
