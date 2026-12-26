import nodePath from 'node:path';
import { app } from 'electron';
import { windowControlsPath } from '../../../../foundation/mac-native';
import { createGitStatusClient } from '@gugu/session-core/git/status-worker';
import {
  type BoundExec,
  type ExecBufferResult,
  type ExecOptions,
  type ExecResult,
} from '@gugu/session-core/exec';
import { contains, FilesRuntime } from '@gugu/session-core/files';
import { GitRuntime, createGitExec } from '@gugu/session-core/git';
import { ResourceMap } from '@gugu/session-core/lib';
import { spawnFsWatchWorker } from '@gugu/session-core/services/fs-watch/worker';
import type { Lease } from '@gugu/session-shared';
import { appScope } from '@main/app/app-scope';
import {
  getDependencyManager,
} from '@main/core/dependencies/dependency-managers';
import { requireTrustedGit } from '@main/core/acp/sandboxed-projects';
import { reviewGitEnv } from './review-git-env';
import { getGitExecutable } from '@main/core/utils/exec';
import { detectSshAuthSock } from '@main/utils/shellEnv';
import { loginShellEnv } from '@main/utils/userEnv';
import { log } from '@main/lib/logger';
import { desktopWorkerPath, startDesktopWorker } from '@main/worker-manifest';
import { ConstantHealthSource } from './health';
import {
  type MachineRuntime,
  type RuntimeManager,
  type RuntimePath,
} from './types';

const nativeRuntimePath: RuntimePath = {
  join: (...parts) => nodePath.join(...parts),
  dirname: (p) => nodePath.dirname(p),
  basename: (p) => nodePath.basename(p),
  isAbsolute: (p) => nodePath.isAbsolute(p),
  relative: (from, to) => nodePath.relative(from, to),
  contains,
};

class DynamicGitExec implements BoundExec {
  readonly file = 'git';
  /** 每次取:登录 shell 快照会在装完 agent 后重采一次。 */
  get env(): NodeJS.ProcessEnv {
    return reviewGitEnv({ processEnv: process.env, loginShellEnv: loginShellEnv(), sshAuthSock: detectSshAuthSock });
  }

  constructor(
    readonly cwd: string,
    private readonly connectionId?: string
  ) {}

  async exec(args: string[], options?: ExecOptions): Promise<ExecResult> {
    return (await this.current(args)).exec(args, options);
  }

  async execStreaming(
    args: string[],
    onStdout: (chunk: string) => boolean | void,
    options?: ExecOptions
  ): Promise<void> {
    return (await this.current(args)).execStreaming(args, onStdout, options);
  }

  async execBuffer(args: string[], options?: ExecOptions): Promise<ExecBufferResult> {
    return (await this.current(args)).execBuffer(args, options);
  }

  withCwd(cwd: string): BoundExec {
    return new DynamicGitExec(cwd, this.connectionId);
  }

  /** The git that runs `args` here, once it may (`requireTrustedGit`). */
  private async current(args: readonly string[]): Promise<BoundExec> {
    const options = { executable: getGitExecutable(this.connectionId), cwd: this.cwd, env: this.env };
    const git = createGitExec(options);
    return await requireTrustedGit(git, args) ? createGitExec({ ...options, sandboxed: true }) : git;
  }
}

class LocalMachineRuntime implements MachineRuntime {
  private readonly scope = appScope.child('local-machine-runtime');
  private readonly watcher = spawnFsWatchWorker({
    entry: desktopWorkerPath('fs-watch'),
    scope: this.scope,
    env: process.platform === 'darwin'
      ? { ...process.env, GUGU_FS_WATCH_NATIVE: windowControlsPath(app) }
      : process.env,
    onError: (context, error) =>
      log.warn('File watching background error', { context, error: String(error) }),
  });
  readonly files = Object.assign(
    new FilesRuntime({
      watcher: this.watcher,
      onError: (context, error) =>
        log.warn('Local file runtime background error', { context, error: String(error) }),
    }),
    { path: nativeRuntimePath }
  );
  private readonly gitStatus = createGitStatusClient(() =>
    startDesktopWorker('git-status')
  );
  readonly git = new GitRuntime({
    statusReader: async (worktree, exec) => {
      const file = getGitExecutable(), { env } = exec;
      const sandboxed = await requireTrustedGit(createGitExec({ executable: file, cwd: worktree, env }), ['status']);
      return this.gitStatus.read({ worktree, file, env, sandboxed });
    },
    exec: new DynamicGitExec(process.cwd()),
    watcher: this.watcher,
    onError: (context, error) =>
      log.warn('Local GitRuntime background error', { context, error: String(error) }),
  });
  readonly health = new ConstantHealthSource();

  async dispose(): Promise<void> {
    await this.files.dispose();
    await this.git.dispose();
    await this.gitStatus.dispose();
    await this.watcher.dispose();
    await this.scope.dispose();
  }
}

async function probeGitDependency(): Promise<void> {
  try {
    const manager = await getDependencyManager();
    await manager.probe('git');
  } catch (error) {
    log.warn('RuntimeManager: Git dependency probe failed', {
      error: String(error),
    });
  }
}

class DefaultRuntimeManager implements RuntimeManager {
  private readonly runtimes = new ResourceMap<MachineRuntime>({
    teardown: (_key, runtime) => runtime.dispose(),
    onError: (context, error) =>
      log.warn('RuntimeManager: runtime teardown failed', { context, error: String(error) }),
  });

  acquire(): Promise<Lease<MachineRuntime>> {
    return this.runtimes.acquire('local', async () => {
      await probeGitDependency();
      return new LocalMachineRuntime();
    });
  }

  async dispose(): Promise<void> {
    await this.runtimes.dispose();
  }
}

export const runtimeManager = new DefaultRuntimeManager();
