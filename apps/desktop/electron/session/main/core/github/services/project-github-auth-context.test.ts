import { err, ok } from '@gugu/session-shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveProjectGitHubAuthContext } from './project-github-auth-context';
import type { ProjectSettings } from '@shared/core/project-settings/project-settings';
import {
  ProjectGitHubAuthContextResolver,
  type ProjectGitHubAuthContextError,
} from './project-github-auth-context-resolver';

type FakeProject = {
  settings: { get(): Promise<ProjectSettings> };
};

const mounted = vi.hoisted(() => ({ settings: {} as Record<string, unknown>, bind: vi.fn() }));
vi.mock('@main/core/projects/project-manager', () => ({
  projectManager: { getProject: () => ({ settings: { get: async () => mounted.settings } }) },
}));
vi.mock('./project-github-account-backfill-instance', () => ({ backfillGitHubAccount: mounted.bind }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));

class FakeProjectLookup {
  private readonly projects = new Map<string, FakeProject>();

  setProject(projectId: string, project: FakeProject): void {
    this.projects.set(projectId, project);
  }

  getProject(projectId: string): FakeProject | undefined {
    return this.projects.get(projectId);
  }
}

class FakeLogger {
  warn = vi.fn();
}

function makeProject(settings: ProjectSettings = {}): FakeProject {
  return {
    settings: { get: vi.fn().mockResolvedValue(settings) },
  };
}

describe('ProjectGitHubAuthContextResolver', () => {
  let projects: FakeProjectLookup;
  let logger: FakeLogger;
  let resolver: ProjectGitHubAuthContextResolver;

  beforeEach(() => {
    projects = new FakeProjectLookup();
    logger = new FakeLogger();
    resolver = new ProjectGitHubAuthContextResolver({
      projects,
      logger,
    });
  });

  it('resolves the selected account from project settings for a mounted project', async () => {
    const project = makeProject({ githubAccountId: ' github.com:42 ' });
    projects.setProject('project-1', project);

    await expect(resolver.resolve('project-1')).resolves.toEqual(
      ok({ accountId: 'github.com:42' })
    );
  });

  it('reports unconfigured when the project settings have no selected GitHub account', async () => {
    projects.setProject('project-1', makeProject({}));

    await expect(resolver.resolve('project-1')).resolves.toEqual(
      err<ProjectGitHubAuthContextError>({
        type: 'unconfigured',
        projectId: 'project-1',
        message: 'No GitHub account is configured for this project.',
      })
    );
  });

  it('reports disabled when the project settings explicitly clear the selected GitHub account', async () => {
    projects.setProject('project-1', makeProject({ githubAccountId: null }));

    await expect(resolver.resolve('project-1')).resolves.toEqual(
      err<ProjectGitHubAuthContextError>({
        type: 'disabled',
        projectId: 'project-1',
        message: 'GitHub API is disabled for this project.',
      })
    );
  });

  it('fails when the project is not mounted instead of silently falling back', async () => {
    await expect(resolver.resolve('project-1')).resolves.toEqual(
      err<ProjectGitHubAuthContextError>({
        type: 'project_not_found',
        projectId: 'project-1',
        message: 'Project project-1 is not mounted.',
      })
    );
  });

  it('fails when account selection cannot be resolved instead of silently falling back', async () => {
    const project = makeProject();
    vi.mocked(project.settings.get).mockRejectedValue(new Error('settings failed'));
    projects.setProject('project-1', project);

    await expect(resolver.resolve('project-1')).resolves.toEqual(
      err<ProjectGitHubAuthContextError>({
        type: 'account_selection_failed',
        projectId: 'project-1',
        message: 'settings failed',
      })
    );
    expect(logger.warn).toHaveBeenCalledWith('Failed to resolve project GitHub account selection', {
      projectId: 'project-1',
      error: 'settings failed',
    });
  });
});

describe('resolveProjectGitHubAuthContext', () => {
  beforeEach(() => {
    mounted.settings = {};
    mounted.bind.mockReset();
  });

  it('binds an account connected after the project was opened', async () => {
    mounted.bind.mockImplementation(async () => {
      mounted.settings = { githubAccountId: 'github.com:42' };
    });

    await expect(resolveProjectGitHubAuthContext('project-1')).resolves.toEqual(ok({ accountId: 'github.com:42' }));
  });

  it('leaves a project that turned GitHub off alone', async () => {
    mounted.settings = { githubAccountId: null };

    await expect(resolveProjectGitHubAuthContext('project-1')).resolves.toMatchObject({ error: { type: 'disabled' } });
    expect(mounted.bind).not.toHaveBeenCalled();
  });
});
