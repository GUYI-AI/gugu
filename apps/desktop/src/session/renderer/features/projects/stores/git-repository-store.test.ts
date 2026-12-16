import type { GitRefsModel, GitRemotesModel } from '@gugu/session-core/git';
import { err, ok } from '@gugu/session-shared';
import { autorun, when } from 'mobx';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gitRepoUpdateChannel, type GitRepoUpdateEvent } from '@shared/core/git/events';
import { GitRepositoryStore } from './git-repository-store';
import type { ProjectSettingsStore } from './project-settings-store';

const mocks = vi.hoisted(() => ({
  getRepoSnapshot: vi.fn(),
  getDefaultBranch: vi.fn(),
  resolveProviderRepository: vi.fn(),
  eventOn: vi.fn(),
  watch: vi.fn(async (..._args: unknown[]) => {}),
  unwatch: vi.fn(async () => {}),
}));

vi.mock('@renderer/lib/ipc', () => ({
  rpc: {
    workspace: { files: { watch: mocks.watch, unwatch: mocks.unwatch } },
    gitRepository: {
      getRepoSnapshot: mocks.getRepoSnapshot,
      getDefaultBranch: mocks.getDefaultBranch,
      resolveProviderRepository: mocks.resolveProviderRepository,
    },
  },
  onMachineEvent: mocks.eventOn,
}));

function refs(ahead: number): GitRefsModel {
  return {
    branches: [
      {
        type: 'local',
        branch: 'feature/push-button',
        remote: { name: 'origin', url: 'git@github.com:owner/repo.git' },
        divergence: { ahead, behind: 0 },
        oid: '1111111111111111111111111111111111111111',
      },
      {
        type: 'remote',
        remote: { name: 'origin', url: 'git@github.com:owner/repo.git' },
        branch: 'feature/push-button',
        oid: '2222222222222222222222222222222222222222',
      },
    ],
  };
}

const remotes: GitRemotesModel = {
  remotes: [{ name: 'origin', url: 'git@github.com:owner/repo.git' }],
};

function snapshot(refsModel: GitRefsModel, sequence = 1, generation = 1) {
  return {
    success: true as const,
    data: {
      refs: { value: refsModel, sequence, generation },
      remotes: { value: remotes, sequence, generation },
    },
  };
}

/** 起来之后读的那份仓库快照落到分支上(分叉是 mobx 计算值):等它,❌ 轮询。 */
async function hydrated(store: GitRepositoryStore, ahead: number): Promise<void> {
  await when(() => store.getBranchDivergence('feature/push-button') !== null);
  expect(store.getBranchDivergence('feature/push-button')?.ahead).toBe(ahead);
}

function createWorkspaceStore(): GitRepositoryStore {
  const store = new GitRepositoryStore(
    'project-1',
    { settings: undefined } as unknown as ProjectSettingsStore,
    'main'
  );
  store.start();
  return store;
}

describe('GitRepositoryStore', () => {
  const repoHandlers = new Set<(event: GitRepoUpdateEvent) => void>();

  // A visible reader keeps the scoped repository topic alive after the initial snapshot resolves.
  async function observeBranch(store: GitRepositoryStore, ahead: number) {
    const stop = autorun(() => { void store.getBranchDivergence('feature/push-button'); });
    await hydrated(store, ahead);
    expect(repoHandlers.size).toBe(1);
    expect(mocks.watch).toHaveBeenCalledExactlyOnceWith('project-1', { kind: 'repository' }, expect.any(String));
    return () => {
      stop();
      expect(repoHandlers.size).toBe(0);
      expect(mocks.unwatch).toHaveBeenCalledExactlyOnceWith('project-1', mocks.watch.mock.calls[0]![2]);
    };
  }

  beforeEach(() => {
    repoHandlers.clear();
    mocks.getRepoSnapshot.mockReset();
    mocks.getDefaultBranch.mockReset();
    mocks.resolveProviderRepository.mockReset();
    mocks.eventOn.mockReset();
    mocks.eventOn.mockImplementation((_machine, channel, handler) => {
      if (channel.name.startsWith(gitRepoUpdateChannel.name + '.')) repoHandlers.add(handler);
      return () => repoHandlers.delete(handler);
    });
    mocks.getRepoSnapshot.mockResolvedValue(snapshot(refs(0)));
    mocks.getDefaultBranch.mockResolvedValue(ok({ defaultBranch: 'main' }));
    mocks.resolveProviderRepository.mockResolvedValue(err({ type: 'no_remote' }));
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('hydrates branch divergence from the repo snapshot and applies pushed refs', async () => {
    const store = createWorkspaceStore();

    const stop = await observeBranch(store, 0);

    for (const handler of repoHandlers) {
      handler({
        projectId: 'project-1',
        update: { kind: 'refs', model: refs(2), sequence: 2, generation: 1 },
      });
    }

    expect(store.getBranchDivergence('feature/push-button')?.ahead).toBe(2);
    stop();
    store.dispose();
  });

  it('ignores repo updates for other projects', async () => {
    const store = createWorkspaceStore();

    const stop = await observeBranch(store, 0);

    for (const handler of repoHandlers) {
      handler({
        projectId: 'project-2',
        update: { kind: 'refs', model: refs(2), sequence: 2, generation: 1 },
      });
    }

    expect(store.getBranchDivergence('feature/push-button')?.ahead).toBe(0);
    stop();
    store.dispose();
  });

  it('ignores stale refs by sequence', async () => {
    mocks.getRepoSnapshot.mockResolvedValue(snapshot(refs(3), 3));
    const store = createWorkspaceStore();

    const stop = await observeBranch(store, 3);

    for (const handler of repoHandlers) {
      handler({
        projectId: 'project-1',
        update: { kind: 'refs', model: refs(1), sequence: 2, generation: 1 },
      });
    }

    expect(store.getBranchDivergence('feature/push-button')?.ahead).toBe(3);
    stop();
    store.dispose();
  });

  it('exposes PR and issue repository URLs from provider capabilities', async () => {
    mocks.resolveProviderRepository.mockResolvedValue(
      ok({
        provider: 'github',
        host: 'ghe.example.com',
        repositoryUrl: 'https://ghe.example.com/acme/repo',
        nameWithOwner: 'acme/repo',
        capabilities: {
          pullRequests: true,
          issues: true,
        },
      })
    );

    const store = createWorkspaceStore();
    await store.providerRepositoryInfo.load();

    expect(store.providerRepository?.host).toBe('ghe.example.com');
    expect(store.pullRequestRepositoryUrl).toBe('https://ghe.example.com/acme/repo');
    expect(store.issueRepositoryUrl).toBe('https://ghe.example.com/acme/repo');

    store.dispose();
  });

  it('clears PR and issue repository URLs when provider resolution fails', async () => {
    mocks.resolveProviderRepository.mockResolvedValue(err({ type: 'no_remote' }));

    const store = createWorkspaceStore();
    await store.providerRepositoryInfo.load();

    expect(store.providerRepository).toBeNull();
    expect(store.pullRequestRepositoryUrl).toBeNull();
    expect(store.issueRepositoryUrl).toBeNull();

    store.dispose();
  });

  it('falls back when default branch resolution returns an expected error', async () => {
    mocks.getDefaultBranch.mockResolvedValue(err({ type: 'not_found' }));

    const store = createWorkspaceStore();
    await store.gitDefaultBranchInfo.load();

    expect(store.gitDefaultBranchInfo.error).toBeUndefined();
    expect(store.remoteData.data.gitDefaultBranch).toBe('main');

    store.dispose();
  });
});
