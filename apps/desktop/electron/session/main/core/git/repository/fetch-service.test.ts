import { ok } from '@gugu/session-shared';
import { afterEach, expect, it, vi } from 'vitest';
import { GitRepositoryFetchService } from './fetch-service';

afterEach(() => vi.useRealTimers());

it.each([[false, 2], [true, 0]])('by itself it fetches at once and every two minutes; only when asked (%s) it leaves that to the person', async (onlyWhenAsked, times) => {
  vi.useFakeTimers();
  const fetch = vi.fn(async () => ok(undefined));
  const service = new GitRepositoryFetchService({ fetch, getRemotes: async () => [{}] } as never, async () => 'origin', async () => onlyWhenAsked);
  service.start();
  await vi.advanceTimersByTimeAsync(2 * 60 * 1000 + 1);
  expect(fetch).toHaveBeenCalledTimes(times);
  await service.fetch();
  expect(fetch).toHaveBeenCalledTimes(times + 1);
  service.stop();
});
