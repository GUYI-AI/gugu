import nodePath from 'node:path';
import { app } from 'electron';
import { windowControlsPath } from '../../../../foundation/mac-native';
import { createGitStatusClient } from '@gugu/session-core/git/status-worker';
import { contains, FilesRuntime } from '@gugu/session-core/files';
import { GitRuntime } from '@gugu/session-core/git';
import { ResourceMap } from '@gugu/session-core/lib';
import { spawnFsWatchWorker } from '@gugu/session-core/services/fs-watch/worker';
import type { Lease } from '@gugu/session-shared';
import { appScope } from '@main/app/app-scope';
import {
  getDependencyManager,
} from '@main/core/dependencies/dependency-managers';
import { gitProgram } from '@main/core/acp/sandboxed-git';
import { RoutedGitExec } from './routed-git-exec';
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
    statusReader: async (worktree, exec) => this.gitStatus.read({
      worktree, file: await gitProgram(worktree), env: exec.env,
    }),
    exec: new RoutedGitExec(process.cwd()),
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
