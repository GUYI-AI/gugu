import { beforeEach, expect, it, vi } from 'vitest';
import type { PullRequest } from '@shared/core/pull-requests/pull-requests';
import { PrStore } from './pr-store';

const rpc = vi.hoisted(() => ({ fetchesByItself: vi.fn(), fetch: vi.fn(), fetchPrForReview: vi.fn(), getChangedFiles: vi.fn() }));
vi.mock('@renderer/lib/ipc', () => ({ rpc: { gitRepository: rpc } }));
vi.mock('@renderer/features/sessions/workspace-backend/workspace-backend', () => ({
  workspaceEvents: {}, workspaceRpc: () => ({ gitWorktree: rpc }),
}));
vi.mock('./session-page-guards', () => ({ isRegistered: () => false }));

const pr = { url: 'u', identifier: '#7', baseRefOid: 'a', headRefOid: 'b', changedFiles: 1, headRefName: 'topic', headRepositoryUrl: 'r' } as PullRequest;
const files = () => new PrStore('p', 'w', undefined as never, undefined as never)['_fetchPrFiles'](pr);

beforeEach(() => {
  vi.resetAllMocks();
  rpc.getChangedFiles.mockResolvedValue({ success: false });
});

it.each([[true, 1], [false, 0]])('a review page lacking a PR\'s commits fetches them by itself only where that is allowed (%s)', async (allowed, times) => {
  rpc.fetchesByItself.mockResolvedValue(allowed);
  await expect(files()).resolves.toEqual([]);
  expect(rpc.fetch).toHaveBeenCalledTimes(times);
  expect(rpc.fetchPrForReview).toHaveBeenCalledTimes(times);
});
