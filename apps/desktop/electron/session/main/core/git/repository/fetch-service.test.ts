import { ok } from '@gugu/session-shared';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GitRepositoryFetchService } from './fetch-service';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('fetches by itself, but not while a sandbox runs there; a person still can', async () => {
  let sandboxed = false;
  const fetch = vi.fn(async () => ok(undefined));
  const service = new GitRepositoryFetchService({ fetch, getRemotes: async () => [{}] } as never, async () => 'origin', () => sandboxed);
  service.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(1);
  sandboxed = true;
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(fetch).toHaveBeenCalledTimes(1);
  await service.fetch();
  expect(fetch).toHaveBeenCalledTimes(2);
  sandboxed = false;
  await vi.advanceTimersByTimeAsync(2 * 60_000);
  expect(fetch).toHaveBeenCalledTimes(3);
  service.stop();
});
