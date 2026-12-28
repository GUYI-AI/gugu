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

it('a review page lacking a PR\'s commits fetches them by itself where it may', async () => {
  rpc.fetchesByItself.mockResolvedValue(true);
  await expect(files()).resolves.toEqual([]);
  expect(rpc.fetch).toHaveBeenCalledOnce();
  expect(rpc.fetchPrForReview).toHaveBeenCalledOnce();
});

it('where it may not fetch, it says why there are no files instead of listing none', async () => {
  rpc.fetchesByItself.mockResolvedValue(false);
  await expect(files()).rejects.toThrow('PR #7');
  expect(rpc.fetch).not.toHaveBeenCalled();
  expect(rpc.fetchPrForReview).not.toHaveBeenCalled();
});
