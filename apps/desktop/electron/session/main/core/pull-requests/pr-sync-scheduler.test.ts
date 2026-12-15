import type { GitRemote } from '@gugu/session-core/git';
import { err, ok } from '@gugu/session-shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prSyncProgressChannel } from '@shared/core/pull-requests/prEvents';
import { prSyncEngine } from './pr-sync-engine';
import { PrSyncScheduler } from './pr-sync-scheduler';

const mocks = vi.hoisted(() => {
  const where = vi.fn();
  const from = vi.fn(() => ({ where }));
  const select = vi.fn(() => ({ from }));
  return {
    db: { select },
    from,
    select,
    where,
    resolveRepository: vi.fn(),
    getProject: vi.fn(),
    projectOn: vi.fn(),
    resolveProjectGitHubAuthContext: vi.fn(),
    emit: vi.fn(),
  };
});

vi.mock('@main/db/client', () => ({
  db: mocks.db,
}));

vi.mock('@main/core/github/services/github-repository-resolver', () => ({
  githubRepositoryResolver: {
    resolve: mocks.resolveRepository,
  },
}));

vi.mock('@main/core/projects/project-manager', () => ({
  projectManager: {
    getProject: mocks.getProject,
    on: mocks.projectOn,
  },
}));

vi.mock('@main/core/projects/settings/project-settings-service', () => ({
  projectSettingsService: {
    on: vi.fn(),
  },
}));

vi.mock('@main/core/sessions/session-workspace-manager', () => ({
  sessionWorkspaceManager: {
    hooks: {
      on: vi.fn(),
    },
  },
}));

vi.mock('./pr-sync-engine', () => ({
  prSyncEngine: {
    cancel: vi.fn(),
    sync: vi.fn(),
    syncSingle: vi.fn(),
  },
}));

vi.mock('@main/core/github/services/project-github-auth-context', () => ({
  resolveProjectGitHubAuthContext: mocks.resolveProjectGitHubAuthContext,
}));

vi.mock('@main/lib/events', () => ({
  events: {
    emit: mocks.emit,
  },
}));

vi.mock('./project-remotes-service', () => ({
  syncProjectRemotes: vi.fn(),
}));

type SchedulerInternals = {
  _getGitHubRemoteUrls(projectId: string): Promise<string[]>;
};

function createProject(
  remotes: GitRemote[] = [{ name: 'origin', url: 'https://github.com/acme/repo.git' }]
) {
  const remoteSubscribers = new Set<() => Promise<void>>();
  const unsubscribe = vi.fn();
  const gitRepository = {
    getRemotes: vi.fn().mockResolvedValue(remotes),
    subscribeRemotes: vi.fn(async (cb: () => Promise<void>) => {
      remoteSubscribers.add(cb);
      return () => { remoteSubscribers.delete(cb); unsubscribe(); };
    }),
  };
  const project = { settings: {}, ctx: {}, gitRepository, git: { open: async () => ({ repository: gitRepository }) } };

  return {
    project,
    unsubscribe,
    emitRemotesChanged: () => Promise.all([...remoteSubscribers].map(cb => cb())),
  };
}

describe('PrSyncScheduler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('follows the first remote, preserves it on read error, and stops sync after removal', async () => {
    vi.useFakeTimers();
    const scheduler = new PrSyncScheduler();
    try {
      const { project, emitRemotesChanged, unsubscribe } = createProject([]);
      mocks.getProject.mockReturnValue(project);
      mocks.resolveRepository.mockResolvedValue(ok({ repositoryUrl: 'https://github.com/acme/repo' }));
      mocks.resolveProjectGitHubAuthContext.mockResolvedValue(ok({ accountId: 'github.com:42' }));
      await scheduler.onProjectMounted('local-only');
      expect(project.gitRepository.subscribeRemotes).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
      project.gitRepository.getRemotes.mockResolvedValue([{ name: 'origin', url: 'https://github.com/acme/repo.git' }]);
      await emitRemotesChanged();
      expect(prSyncEngine.sync).toHaveBeenCalledOnce();
      project.gitRepository.getRemotes.mockRejectedValueOnce(new Error('git unavailable'));
      await emitRemotesChanged();
      await vi.advanceTimersByTimeAsync(330_000);
      expect(prSyncEngine.sync).toHaveBeenCalledTimes(2);
      expect(prSyncEngine.cancel).not.toHaveBeenCalled();
      project.gitRepository.getRemotes.mockResolvedValue([]);
      await emitRemotesChanged();
      expect(prSyncEngine.cancel).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
      expect(unsubscribe).not.toHaveBeenCalled();
      scheduler.dispose();
      expect(unsubscribe).toHaveBeenCalledOnce();
    } finally {
      scheduler.dispose();
      vi.useRealTimers();
    }
  });

  it('keeps a known enterprise remote scheduled while its host is unreachable', async () => {
    vi.useFakeTimers();
    const scheduler = new PrSyncScheduler();
    try {
      const url = 'https://github.example.test/demo/repo';
      const { project, emitRemotesChanged } = createProject([{ name: 'origin', url }]);
      mocks.getProject.mockReturnValue(project);
      mocks.resolveRepository.mockResolvedValue(ok({ repositoryUrl: url }));
      mocks.resolveProjectGitHubAuthContext.mockResolvedValue(ok({ accountId: 'enterprise' }));
      await scheduler.onProjectMounted('p');
      mocks.resolveRepository.mockResolvedValueOnce(err({ type: 'host_unreachable', host: 'github.example.test', reason: 'offline' }));
      await emitRemotesChanged();
      expect(prSyncEngine.cancel).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(930_000);
      expect(prSyncEngine.sync).toHaveBeenCalledTimes(4);
    } finally {
      scheduler.dispose();
      vi.useRealTimers();
    }
  });

  it('discards a late open and a late config subscription after unmount', async () => {
    vi.useFakeTimers();
    const scheduler = new PrSyncScheduler();
    try {
      const { project } = createProject();
      mocks.getProject.mockReturnValue(project);
      const opening = Promise.withResolvers<Awaited<ReturnType<typeof project.git.open>>>();
      vi.spyOn(project.git, 'open').mockReturnValueOnce(opening.promise);
      const mount = scheduler.onProjectMounted('p');
      scheduler.onProjectUnmounted('p');
      opening.resolve({ repository: project.gitRepository });
      await mount;
      expect(project.gitRepository.subscribeRemotes).not.toHaveBeenCalled();

      const waiting = Promise.withResolvers<() => void>();
      project.gitRepository.subscribeRemotes.mockReturnValueOnce(waiting.promise);
      const second = scheduler.onProjectMounted('p');
      await Promise.resolve();
      expect(project.gitRepository.subscribeRemotes).toHaveBeenCalledOnce();
      scheduler.dispose();
      const stop = vi.fn();
      waiting.resolve(stop);
      await second;
      expect(stop).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(330_000);
      expect(prSyncEngine.sync).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      scheduler.dispose();
      vi.useRealTimers();
    }
  });

  it('resyncs when repository remotes change', async () => {
    vi.useFakeTimers();
    try {
      const { project, emitRemotesChanged } = createProject();
      mocks.getProject.mockReturnValue(project);
      mocks.resolveRepository.mockResolvedValue(
        ok({
          host: 'github.com',
          repositoryUrl: 'https://github.com/acme/repo',
          nameWithOwner: 'acme/repo',
          owner: 'acme',
          repo: 'repo',
        })
      );
      mocks.resolveProjectGitHubAuthContext.mockResolvedValue(ok({ accountId: 'github.com:42' }));

      const scheduler = new PrSyncScheduler();

      await scheduler.onProjectMounted('project-1');

      expect(project.gitRepository.subscribeRemotes).toHaveBeenCalledTimes(1);
      expect(prSyncEngine.sync).toHaveBeenCalledTimes(1);

      // 远端变了之后的重同步是一串 promise(不经定时器;5 分钟的增量定时器在这里够不着)。
      const resynced = Promise.withResolvers<void>();
      vi.mocked(prSyncEngine.sync).mockImplementationOnce((() => resynced.resolve()) as never);
      emitRemotesChanged();
      await resynced.promise;
      expect(prSyncEngine.sync).toHaveBeenCalledTimes(2);
      expect(prSyncEngine.cancel).toHaveBeenCalledWith('https://github.com/acme/repo');

      scheduler.onProjectUnmounted('project-1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('unsubscribes repository listeners on project unmount and scheduler dispose', async () => {
    vi.useFakeTimers();
    try {
      mocks.resolveRepository.mockResolvedValue(
        ok({
          host: 'github.com',
          repositoryUrl: 'https://github.com/acme/repo',
          nameWithOwner: 'acme/repo',
          owner: 'acme',
          repo: 'repo',
        })
      );
      mocks.resolveProjectGitHubAuthContext.mockResolvedValue(ok({ accountId: 'github.com:42' }));

      const mounted = createProject();
      mocks.getProject.mockReturnValue(mounted.project);
      const scheduler = new PrSyncScheduler();

      await scheduler.onProjectMounted('project-1');
      scheduler.onProjectUnmounted('project-1');
      expect(mounted.unsubscribe).toHaveBeenCalledTimes(1);

      const disposed = createProject();
      mocks.getProject.mockReturnValue(disposed.project);

      await scheduler.onProjectMounted('project-2');
      scheduler.dispose();
      expect(disposed.unsubscribe).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not sync mounted project remotes when account resolution fails', async () => {
    const { project } = createProject();
    mocks.getProject.mockReturnValue(project);
    mocks.resolveRepository.mockResolvedValue(
      ok({
        host: 'github.com',
        repositoryUrl: 'https://github.com/acme/repo',
        nameWithOwner: 'acme/repo',
        owner: 'acme',
        repo: 'repo',
      })
    );
    mocks.resolveProjectGitHubAuthContext.mockResolvedValue(
      err({
        type: 'account_selection_failed',
        projectId: 'project-1',
        message: 'git config failed',
      })
    );

    const scheduler = new PrSyncScheduler();

    await scheduler.onProjectMounted('project-1');

    expect(prSyncEngine.sync).not.toHaveBeenCalled();
  });

  it('emits a sync error for unconfigured project GitHub account selection', async () => {
    const { project } = createProject();
    mocks.getProject.mockReturnValue(project);
    mocks.resolveRepository.mockResolvedValue(
      ok({
        host: 'github.com',
        repositoryUrl: 'https://github.com/acme/repo',
        nameWithOwner: 'acme/repo',
        owner: 'acme',
        repo: 'repo',
      })
    );
    mocks.resolveProjectGitHubAuthContext.mockResolvedValue(
      err({
        type: 'unconfigured',
        projectId: 'project-1',
        message: 'No GitHub account is configured for this project.',
      })
    );

    const scheduler = new PrSyncScheduler();

    await scheduler.onProjectMounted('project-1');

    expect(prSyncEngine.sync).not.toHaveBeenCalled();
    expect(mocks.emit).toHaveBeenCalledWith(prSyncProgressChannel, {
      remoteUrl: 'https://github.com/acme/repo',
      kind: 'incremental',
      status: 'error',
      error: 'No GitHub account is configured for this project.',
    });
  });

  it('stays silent when project GitHub API is explicitly disabled', async () => {
    const { project } = createProject();
    mocks.getProject.mockReturnValue(project);
    mocks.resolveRepository.mockResolvedValue(
      ok({
        host: 'github.com',
        repositoryUrl: 'https://github.com/acme/repo',
        nameWithOwner: 'acme/repo',
        owner: 'acme',
        repo: 'repo',
      })
    );
    mocks.resolveProjectGitHubAuthContext.mockResolvedValue(
      err({
        type: 'disabled',
        projectId: 'project-1',
        message: 'GitHub API is disabled for this project.',
      })
    );

    const scheduler = new PrSyncScheduler();

    await scheduler.onProjectMounted('project-1');

    expect(prSyncEngine.sync).not.toHaveBeenCalled();
    expect(mocks.emit).not.toHaveBeenCalled();
  });

  it('re-resolves project account context for each scheduled sync tick', async () => {
    vi.useFakeTimers();
    try {
      const { project } = createProject();
      mocks.getProject.mockReturnValue(project);
      mocks.resolveRepository.mockResolvedValue(
        ok({
          host: 'github.com',
          repositoryUrl: 'https://github.com/acme/repo',
          nameWithOwner: 'acme/repo',
          owner: 'acme',
          repo: 'repo',
        })
      );
      mocks.resolveProjectGitHubAuthContext
        .mockResolvedValueOnce(ok({ accountId: 'github.com:42' }))
        .mockResolvedValueOnce(ok({ accountId: 'github.com:84' }));

      const scheduler = new PrSyncScheduler();

      await scheduler.onProjectMounted('project-1');
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000);

      expect(prSyncEngine.sync).toHaveBeenNthCalledWith(1, 'https://github.com/acme/repo', {
        accountId: 'github.com:42',
      });
      expect(prSyncEngine.sync).toHaveBeenNthCalledWith(2, 'https://github.com/acme/repo', {
        accountId: 'github.com:84',
      });

      scheduler.onProjectUnmounted('project-1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('resyncs with fresh account context without rebuilding intervals when project settings change', async () => {
    vi.useFakeTimers();
    let clearIntervalSpy: ReturnType<typeof vi.spyOn> | undefined;
    try {
      clearIntervalSpy = vi.spyOn(global, 'clearInterval');
      const { project } = createProject();
      mocks.getProject.mockReturnValue(project);
      mocks.resolveRepository.mockResolvedValue(
        ok({
          host: 'github.com',
          repositoryUrl: 'https://github.com/acme/repo',
          nameWithOwner: 'acme/repo',
          owner: 'acme',
          repo: 'repo',
        })
      );
      mocks.resolveProjectGitHubAuthContext
        .mockResolvedValueOnce(ok({ accountId: 'github.com:42' }))
        .mockResolvedValueOnce(ok({ accountId: 'github.com:84' }))
        .mockResolvedValueOnce(ok({ accountId: 'github.com:126' }));

      const scheduler = new PrSyncScheduler();

      await scheduler.onProjectMounted('project-1');
      clearIntervalSpy.mockClear();

      await scheduler.onProjectSettingsChanged('project-1');
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000);

      expect(prSyncEngine.cancel).toHaveBeenCalledWith('https://github.com/acme/repo');
      expect(clearIntervalSpy).not.toHaveBeenCalled();
      expect(prSyncEngine.sync).toHaveBeenNthCalledWith(1, 'https://github.com/acme/repo', {
        accountId: 'github.com:42',
      });
      expect(prSyncEngine.sync).toHaveBeenNthCalledWith(2, 'https://github.com/acme/repo', {
        accountId: 'github.com:84',
      });
      expect(prSyncEngine.sync).toHaveBeenNthCalledWith(3, 'https://github.com/acme/repo', {
        accountId: 'github.com:126',
      });

      scheduler.onProjectUnmounted('project-1');
    } finally {
      clearIntervalSpy?.mockRestore();
      vi.useRealTimers();
    }
  });

  it('does not re-probe DB-backed fallback remotes', async () => {
    mocks.where.mockResolvedValue([
      { remoteUrl: 'https://ghe.example.com/acme/repo' },
      { remoteUrl: 'not-a-remote' },
    ]);

    const scheduler = new PrSyncScheduler() as unknown as SchedulerInternals;

    await expect(scheduler._getGitHubRemoteUrls('project-1')).resolves.toEqual([
      'https://ghe.example.com/acme/repo',
    ]);
    expect(mocks.resolveRepository).not.toHaveBeenCalled();
  });
});
