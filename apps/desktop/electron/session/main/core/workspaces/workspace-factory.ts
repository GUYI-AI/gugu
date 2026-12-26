import type { CanonicalPath } from '@gugu/session-core/files';
import { LocalSessionProvider } from '@main/core/sessions/impl/local-session';
import type { SessionProvider } from '@main/core/sessions/types';
import { LocalExecutionContext } from '@main/core/execution-context/local-execution-context';
import { DirectoryGit, workspaceGit } from '@main/core/git/repository/directory-git';
import { previewServerService } from '@main/core/preview-servers/preview-server-service-instance';
import type { RuntimeManager } from '@main/core/runtime/types';
import { workspaceFileIndexService } from '@main/core/search/workspace-file-index-service';
import { appSettingsService } from '@main/core/settings/settings-service';
import { resolveLocalAutomationShell } from '@main/core/terminal-shell/resolver';
import type { ResolvedShellProfile } from '@main/core/terminal-shell/types';
import { LocalTerminalProvider } from '@main/core/terminals/impl/local-terminal-provider';
import { runLifecycleScriptWithPolicy } from '@main/core/terminals/lifecycle-script-coordinator';
import type { TerminalProvider } from '@main/core/terminals/terminal-provider';
import type { Workspace } from '@main/core/workspaces/workspace';
import { LifecycleScriptService } from '@main/core/workspaces/workspace-lifecycle-service';
import { type WorkspaceFactoryResult } from '@main/core/workspaces/workspace-registry';
import { isFileNotFoundError, type IFileSystem } from '@gugu/session-core/files';
import { watchPath } from '../files/watch-path';
import { WorkspaceTreeError } from './workspace-runtime';
import {
  PROJECT_CONFIG_FILE,
  PROJECT_CONFIG_FILE_NAMES,
} from '@shared/core/project-settings/project-settings';
import type { MountedSession } from '@main/core/sessions/session-builder';
import { getEffectiveSessionSettings } from '../projects/settings/effective-session-settings';
import type { ProjectSettingsProvider } from '../projects/settings/provider';
import { resolveTmuxEnabled } from '../projects/settings/resolve-tmux-enabled';
import { TEARDOWN_SCRIPT_WAIT_MS } from '../sessions/provision-session-error';
import { getSessionEnvVars } from './workspace-env';
import { sandboxedAround } from '../acp/sandboxed-projects';

// 导出给 workspace-git-context(#7341:挂上来的文件夹按它自己的目录判 git)。
export type WorkspaceFactoryContext = {
  /** 第一次把这个工作区挂上的那条会话。 */
  session: MountedSession;
  workDir: CanonicalPath;
  projectId: string;
  projectPath: string;
  workspaceRuntime: { manager: Pick<RuntimeManager, 'acquire'> };
  settings: ProjectSettingsProvider;
  logPrefix: string;
  /**
   * The repository this workspace's directory belongs to (the project's own, for its root). Absent = the workspace's
   * directory is its own repository or none (#7341 attached folders); the workspace then reads and owns it.
   */
  git?: DirectoryGit;
  extraHooks?: {
    onCreate?: (ws: Workspace) => Promise<void>;
    onDestroy?: (ws: Workspace) => Promise<void>;
    onDetach?: (ws: Workspace) => Promise<void>;
  };
};

/**
 * Returns a factory function suitable for passing to `WorkspaceRegistry.acquire`.
 * Constructs the workspace and wires lifecycle
 * script hooks. Provider-specific hooks (e.g. git watcher) are passed via `extraHooks`.
 */
export function createWorkspaceFactory(
  workspaceId: string,
  context: WorkspaceFactoryContext
): () => Promise<WorkspaceFactoryResult> {
  return async () => {
    const workDir = context.workDir;

    const ctx = new LocalExecutionContext();

    const runtime = await context.workspaceRuntime.manager.acquire();
    const filesRuntime = runtime.value.files;
    const openedFileSystem = filesRuntime.fileSystem();
    if (!openedFileSystem.success) {
      await runtime.release();
      throw new Error(`Failed to open file system: ${openedFileSystem.error.message}`);
    }
    const fileSystem = openedFileSystem.data;
    const folder = await fileSystem.stat(workDir);
    if (!folder.success || folder.data.type !== 'directory') {
      await runtime.release();
      throw new WorkspaceTreeError(folder.success ? { type: 'not-directory', path: workDir }
        : isFileNotFoundError(folder.error) ? { type: 'not-found', path: workDir } : folder.error);
    }
    const configPath = await resolveWorkspaceConfigPath(fileSystem, (name) =>
      filesRuntime.path.join(workDir, name)
    );

    // Settings (shared)
    const projectSettings = await context.settings.get();
    const defaultBranch = await context.settings.getDefaultBranch();
    const bootstrapSessionEnvVars = getSessionEnvVars({
      session: context.session,
      sessionPath: workDir,
      projectPath: context.projectPath,
      defaultBranch,
      portSeed: workDir,
    });
    const resolveTmux = () => resolveTmuxEnabled(context.settings, context.projectId);
    const sessionLevelSettings = await getEffectiveSessionSettings({
      projectSettings: context.settings,
      sessionFs: fileSystem,
      sessionConfigPath: configPath,
    });
    const shellSetup = sessionLevelSettings.shellSetup ?? projectSettings.shellSetup;
    const scripts = sessionLevelSettings.scripts;

    // Workspace terminal provider (used only by lifecycle scripts)
    const workspaceTerminals = new LocalTerminalProvider({
      projectId: context.projectId,
      workspaceId,
      scopeId: workspaceId,
      sessionPath: workDir,
      tmux: resolveTmux,
      shellSetup,
      ctx,
      sessionEnvVars: bootstrapSessionEnvVars,
    });

    const lifecycleService = new LifecycleScriptService({
      projectId: context.projectId,
      workspaceId,
      terminals: workspaceTerminals,
    });

    const directoryGit = context.git ??
      new DirectoryGit(workDir, filesRuntime.path.join(workDir, '.git'), runtime.value.git, fileSystem, context.settings);
    const git = workspaceGit(directoryGit, workDir, runtime.value.git);
    const watches = new Set<() => void>();
    let disposed = false;
    const own = async (opening: Promise<() => void>, ended: () => void) => {
      const stop = await opening;
      const finish = () => { if (watches.delete(finish)) { stop(); ended(); } };
      watches.add(finish);
      if (disposed) finish();
      return () => { if (watches.delete(finish)) stop(); };
    };
    const workspace: Workspace = {
      watchGit: (notify, ended) => own(git.subscribe(notify), ended),
      watchPath: (target, kind, notify, ended) => own(watchPath(filesRuntime, workDir, target, kind, notify), ended),
      nudge: async () => {
        await git.read();
        return filesRuntime.nudge(workDir);
      },
      id: workspaceId,
      path: workDir,
      configPath,
      fileSystem,
      git: git.read,
      settings: context.settings,
      lifecycleService,
      dispose: async () => {
        disposed = true;
        for (const finish of watches) finish();
        await git.close();
        if (!context.git) await directoryGit.close();
        workspaceFileIndexService.onWorkspaceDeactivated(workspaceId);
        await runtime.release();
      },
    };

    const { logPrefix } = context;

    return {
      workspace,

      onCreateSideEffect: (ws) => {
        void workspaceFileIndexService.onWorkspaceActivated(workspaceId, {
          rootPath: ws.path,
          enumerate: (root, options) => {
            const fs = filesRuntime.fileSystem();
            return fs.success ? fs.data.enumerate(root, options) : fs;
          },
        });
        void (async () => {
          // `@@@scripts-by-hand`: the project's code is its agent's to change, and so is whatever these run.
          if (await sandboxedAround(ws.path)) return;
          if (scripts?.setup && (projectSettings.autoRunSetupScriptOnSessionCreation ?? true)) {
            const setupResult = await runLifecycleScriptWithPolicy({
              workspace: ws,
              projectId: context.projectId,
              workspaceId,
              type: 'setup',
              script: scripts.setup,
              shellSetup,
              origin: 'auto-setup',
              policy: {
                respawnAfterExit: true,
                logFailure: true,
                surfaceFailure: true,
                continueOnFailure: true,
              },
              logPrefix,
            });
            if (setupResult.kind !== 'succeeded') return;
          }

          if (scripts?.run && (projectSettings.autoRunRunScriptOnSessionCreation ?? false)) {
            await runLifecycleScriptWithPolicy({
              workspace: ws,
              projectId: context.projectId,
              workspaceId,
              type: 'run',
              script: scripts.run,
              shellSetup,
              origin: 'auto-run',
              policy: {
                respawnAfterExit: true,
                logFailure: true,
                surfaceFailure: true,
                continueOnFailure: true,
              },
              logPrefix,
            });
          }
        })();
      },

      onCreate: context.extraHooks?.onCreate,

      onDestroy: async (ws) => {
        await previewServerService.stopForWorkspace(context.projectId, workspaceId);
        const latestProjectSettings = await context.settings.get();
        const latestSessionSettings = await getEffectiveSessionSettings({
          projectSettings: context.settings,
          sessionFs: ws.fileSystem,
          sessionConfigPath: ws.configPath,
        });
        const latestShellSetup = latestSessionSettings.shellSetup ?? latestProjectSettings.shellSetup;
        const teardownScript = latestSessionSettings.scripts?.teardown;

        if (teardownScript && !await sandboxedAround(ws.path)) {
          await runLifecycleScriptWithPolicy({
            workspace: ws,
            projectId: context.projectId,
            workspaceId,
            type: 'teardown',
            script: teardownScript,
            shellSetup: latestShellSetup,
            origin: 'workspace-destroy',
            policy: {
              timeoutMs: TEARDOWN_SCRIPT_WAIT_MS,
              logFailure: true,
              surfaceFailure: false,
              continueOnFailure: true,
            },
            logPrefix,
          });
        }
        await context.extraHooks?.onDestroy?.(ws);
      },

      onDetach: async (ws) => {
        await previewServerService.stopForWorkspace(context.projectId, workspaceId);
        await context.extraHooks?.onDetach?.(ws);
      },
    };
  };
}

type SessionMountOpts = {
  projectId: string;
  sessionId: string;
  workspaceId: string;
  sessionPath: string;
  tmuxEnabled: boolean | (() => Promise<boolean>);
  shellSetup?: string;
  sessionEnvVars: Record<string, string>;
};

async function resolveLocalSessionShellProfile(): Promise<ResolvedShellProfile> {
  const { defaultShell } = await appSettingsService.get('terminal');
  return await resolveLocalAutomationShell({ intent: defaultShell });
}

/**
 * Creates the session-scoped conversation and terminal providers.
 */
export async function buildSessionProviders(
  opts: SessionMountOpts
): Promise<{ sessions: SessionProvider; terminals: TerminalProvider }> {
  const ctx = new LocalExecutionContext();
  const sessionShellProfile = await resolveLocalSessionShellProfile();
  return {
    sessions: new LocalSessionProvider({
      projectId: opts.projectId,
      sessionPath: opts.sessionPath,
      workspaceId: opts.workspaceId,
      tmux: opts.tmuxEnabled,
      shellSetup: opts.shellSetup,
      shellProfile: sessionShellProfile,
      ctx,
      sessionEnvVars: opts.sessionEnvVars,
    }),
    terminals: new LocalTerminalProvider({
      projectId: opts.projectId,
      workspaceId: opts.workspaceId,
      scopeId: opts.sessionId,
      sessionPath: opts.sessionPath,
      tmux: opts.tmuxEnabled,
      shellSetup: opts.shellSetup,
      ctx,
      sessionEnvVars: opts.sessionEnvVars,
    }),
  };
}

/**
 * Resolves the task-level environment variables and settings from an already-acquired workspace.
 * Used by providers after `workspaceRegistry.acquire` to avoid duplicating settings reads.
 */
export async function resolveSessionEnv(
  session: MountedSession,
  workspace: Pick<Workspace, 'path' | 'fileSystem' | 'configPath'>,
  projectPath: string,
  settings: ProjectSettingsProvider,
  projectId?: string
): Promise<{
  sessionEnvVars: Record<string, string>;
  tmuxEnabled: boolean | (() => Promise<boolean>);
  shellSetup?: string;
}> {
  const projectSettings = await settings.get();
  const defaultBranch = await settings.getDefaultBranch();
  const sessionLevelSettings = await getEffectiveSessionSettings({
    projectSettings: settings,
    sessionFs: workspace.fileSystem,
    sessionConfigPath: workspace.configPath,
  });
  return {
    sessionEnvVars: getSessionEnvVars({
      session,
      sessionPath: workspace.path,
      projectPath,
      defaultBranch,
      portSeed: workspace.path,
    }),
    tmuxEnabled: () => resolveTmuxEnabled(settings, projectId),
    shellSetup: sessionLevelSettings.shellSetup ?? projectSettings.shellSetup,
  };
}

async function resolveWorkspaceConfigPath(
  fileSystem: Pick<IFileSystem, 'stat'>,
  join: (name: string) => string
): Promise<string> {
  for (const name of PROJECT_CONFIG_FILE_NAMES) {
    const candidate = join(name);
    const found = await fileSystem.stat(candidate);
    // A folder there is a sandbox's stand-in (`@@@stand-ins`).
    if (found.success && found.data.type !== 'directory') return candidate;
  }
  return join(PROJECT_CONFIG_FILE);
}
