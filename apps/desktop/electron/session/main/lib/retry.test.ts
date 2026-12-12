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

it.each([429, 403])('respects the Retry-After window on a throttled %i', async (status) => {
  vi.useFakeTimers();
  const error = { status, response: { headers: { 'retry-after': '5' } } };
  const request = vi.fn().mockRejectedValueOnce(error).mockResolvedValueOnce('ok');
  const result = withRetry(request).catch(() => 'rejected');

  await vi.advanceTimersByTimeAsync(4_999);
  expect(request).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(request).toHaveBeenCalledTimes(2);
  await expect(result).resolves.toBe('ok');
});

it.each([
  { status: 403 },
  { status: 403, response: { headers: { 'retry-after': '1x' } } },
  { status: 429, response: { headers: { 'retry-after': '31' } } },
])('returns the original error for forbidden or over-budget requests: %o', async (error) => {
  vi.useFakeTimers();
  const request = vi.fn().mockRejectedValue(error);
  const result = expect(withRetry(request)).rejects.toBe(error);

  await vi.runAllTimersAsync();
  await result;
  expect(request).toHaveBeenCalledTimes(1);
});

it('can still cancel during a server-directed wait', async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const error = { status: 429, response: { headers: { 'retry-after': '5' } } };
  const request = vi.fn().mockRejectedValue(error);
  const result = expect(withRetry(request, { signal: controller.signal })).rejects.toBe(error);

  await vi.advanceTimersByTimeAsync(2_000);
  controller.abort();
  await vi.runAllTimersAsync();
  await result;
  expect(request).toHaveBeenCalledTimes(1);
});

it('keeps the exponential floor and attempt limit for a short Retry-After', async () => {
  vi.useFakeTimers();
  const error = { status: 429, response: { headers: { 'retry-after': '1' } } };
  const request = vi.fn().mockRejectedValue(error);
  const result = expect(withRetry(request)).rejects.toBe(error);

  await vi.advanceTimersByTimeAsync(2_999);
  expect(request).toHaveBeenCalledTimes(2);
  await vi.runAllTimersAsync();
  await result;
  expect(request).toHaveBeenCalledTimes(3);
});
