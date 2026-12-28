import type { IFileSystem } from '@gugu/session-core/files';
import { err, ok } from '@gugu/session-shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { computeProjectSettingsOverrideState } from './project-settings-override-state';
import {
  getProjectSettingsWriteTargets,
  resolveAllProjectSettingsTargets,
} from './project-settings-target-resolver';

const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  workspaceGet: vi.fn(),
  listForProject: vi.fn(),
}));

vi.mock('@main/core/workspaces/workspace-registry', () => ({
  workspaceRegistry: {
    get: mocks.workspaceGet,
    listForProject: mocks.listForProject,
  },
}));

vi.mock('@main/db/client', () => ({
  db: {
    select: mocks.select,
  },
}));

vi.mock('../../utils', () => ({
  resolveWorkspace: async (_projectId: string, workspaceId: string) => mocks.workspaceGet(workspaceId) ?? null,
}));

vi.mock('@main/lib/logger', () => ({
  log: {
    warn: vi.fn(),
  },
}));

const repoPath = '/repo';
const configPath = `${repoPath}/.gugu.json`;

function createMemoryFileSystem(initialFiles: Record<string, string> = {}) {
  const files = new Map(
    Object.entries(initialFiles).map(([filePath, content]) => [
      filePath.startsWith('/') ? filePath : `${repoPath}/${filePath}`,
      content,
    ])
  );
  const fileSystem = {
    exists: vi.fn(async (filePath: string) => ok(files.has(filePath))),
    readText: vi.fn(async (filePath: string) => {
      const content = files.get(filePath);
      if (content === undefined) {
        return err({
          type: 'fs-error' as const,
          path: filePath,
          message: `Missing file: ${filePath}`,
          code: 'ENOENT',
        });
      }
      return ok({ content, truncated: false, totalSize: Buffer.byteLength(content) });
    }),
    writeText: vi.fn(async (filePath: string, content: string) => {
      files.set(filePath, content);
      return ok({ bytesWritten: Buffer.byteLength(content) });
    }),
    readBytes: vi.fn(),
    writeBytes: vi.fn(),
    stat: vi.fn(),
    mkdir: vi.fn(),
    remove: vi.fn(),
    rename: vi.fn(),
    realPath: vi.fn(),
    copyFile: vi.fn(),
    glob: vi.fn(),
    enumerate: vi.fn(),
  };
  return fileSystem as unknown as IFileSystem & typeof fileSystem;
}

function joinPath(...parts: string[]): string {
  return parts.join('/').replace(/\/+/g, '/');
}

function configPathForDirectory(directoryPath: string): string {
  return joinPath(directoryPath, '.gugu.json');
}

function projectFixture(fileSystem: IFileSystem, overrides: Record<string, unknown> = {}) {
  return {
    projectId: 'project-1',
    repoPath,
    fileSystem,
    projectConfigPath: configPath,
    resolveProjectPath: (relativePath: string) => joinPath(repoPath, relativePath),
    configPathForDirectory,
    ...overrides,
  };
}

function workspaceFixture(workspacePath: string, fileSystem: IFileSystem) {
  return {
    path: workspacePath,
    fileSystem,
    configPath: configPathForDirectory(workspacePath),
  };
}

describe('project settings targets', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.workspaceGet.mockReturnValue(undefined);
    mocks.listForProject.mockReturnValue([]);
  });

  it('lists each session working copy once and excludes the project root working directory', async () => {
    const projectRootFs = createMemoryFileSystem({
      '.gugu.json': JSON.stringify({ shellSetup: 'root setup' }),
    });
    const worktreeFs = createMemoryFileSystem({
      '/repo/.emdash/worktrees/session-two/.gugu.json': JSON.stringify({
        shellSetup: 'worktree setup',
      }),
    });
    const findBranchAnywhere = vi.fn();
    const project = projectFixture(projectRootFs, {
      worktreeService: {
        findBranchAnywhere,
      },
    });
    mocks.workspaceGet.mockImplementation((workspaceId: string) => {
      if (workspaceId === 'root-workspace') {
        return workspaceFixture('/repo', projectRootFs);
      }
      if (workspaceId === 'worktree-workspace') {
        return workspaceFixture('/repo/.emdash/worktrees/session-two', worktreeFs);
      }
      return undefined;
    });
    mocks.select
      .mockReturnValueOnce({
        from: () => ({
          where: () => ({
            limit: vi.fn().mockResolvedValue([{ name: 'Repo Name' }]),
          }),
        }),
      })
      .mockReturnValueOnce({
        from: () => ({
          where: vi.fn().mockResolvedValue([
            { id: 's-root', config: { version: '1', type: 'acp', agentDisplayName: 'Root Session' }, workspaceId: 'root-workspace' },
            { id: 's-two', config: { version: '1', type: 'acp', agentDisplayName: 'Session Two' }, workspaceId: 'worktree-workspace' },
            // 同一个工作区上的第二条会话:目标只列一次。
            { id: 's-two-fork', config: { version: '1', type: 'acp', agentDisplayName: 'Session Two Fork' }, workspaceId: 'worktree-workspace' },
          ]),
        }),
      });

    const resolvedTargets = await resolveAllProjectSettingsTargets(project as never);
    const targets = getProjectSettingsWriteTargets(resolvedTargets);
    const overrideState = await computeProjectSettingsOverrideState(resolvedTargets);

    expect(targets).toEqual([
      { type: 'project', label: 'Repo Name', path: '/repo' },
      {
        type: 'workspace',
        workspaceId: 'worktree-workspace',
        label: 'Session Two',
        path: '/repo/.emdash/worktrees/session-two',
      },
    ]);
    expect(overrideState.shellSetup).toEqual([
      { label: 'Repo Name', path: '/repo', value: 'root setup' },
      {
        label: 'Session Two',
        path: '/repo/.emdash/worktrees/session-two',
        value: 'worktree setup',
      },
    ]);
  });

  it('detects workspace setting overrides from .gugu.json files', async () => {
    const projectFs = createMemoryFileSystem({
      '.gugu.json': JSON.stringify({
        preservePatterns: ['.env', '.env.local'],
        shellSetup: 'nvm use',
        scripts: {
          setup: 'pnpm install',
          run: 'pnpm dev',
          teardown: 'docker compose down',
        },
      }),
    });
    const project = projectFixture(projectFs, {
      worktreeService: {
        findBranchAnywhere: vi.fn(),
      },
    });
    mocks.select
      .mockReturnValueOnce({
        from: () => ({
          where: () => ({
            limit: vi.fn().mockResolvedValue([{ name: 'Repo Name' }]),
          }),
        }),
      })
      .mockReturnValueOnce({
        from: () => ({
          where: vi.fn().mockResolvedValue([]),
        }),
      });

    await expect(
      computeProjectSettingsOverrideState(await resolveAllProjectSettingsTargets(project as never))
    ).resolves.toEqual({
      preservePatterns: [
        {
          label: 'Repo Name',
          path: '/repo',
          value: '.env\n.env.local',
        },
      ],
      shellSetup: [
        {
          label: 'Repo Name',
          path: '/repo',
          value: 'nvm use',
        },
      ],
      'scripts.setup': [
        {
          label: 'Repo Name',
          path: '/repo',
          value: 'pnpm install',
        },
      ],
      'scripts.run': [
        {
          label: 'Repo Name',
          path: '/repo',
          value: 'pnpm dev',
        },
      ],
      'scripts.teardown': [
        {
          label: 'Repo Name',
          path: '/repo',
          value: 'docker compose down',
        },
      ],
    });
  });
});
