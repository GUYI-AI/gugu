import { findWindowsRegisteredPaths } from '@gugu/core/local/windowsRegistry';
import { realpath as fsRealpath } from 'node:fs/promises';
import { execFile } from '@gugu/core/local/childProcess';
import { promisify } from 'node:util';
import {
  getGitExecutable,
  isMissingGitExecutableError,
  missingGitExecutableError,
} from '@main/core/utils/exec';
import { findWindowsCommandPaths, isWindowsScript, spawnOwnedChild } from '@gugu/session-core/exec';
import { NON_INTERACTIVE_GIT_ENV } from './non-interactive-git-env';
import { runProgram } from '../../../../foundation/run-program';
import { buildExternalToolEnv } from '../../../../foundation/external-tool-env';
import { refreshUserPath } from '@main/utils/userEnv';
import type { ExecContextOptions, ExecResult, IExecutionContext } from '@gugu/session-core/exec';
import { anySignal } from '@gugu/core/shared/anySignal';

const execFileAsync = promisify(execFile);

function buildNonInteractiveGitEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    ...NON_INTERACTIVE_GIT_ENV,
  };
}

export class LocalExecutionContext implements IExecutionContext {
  readonly root: string;
  readonly supportsLocalSpawn = true;

  private readonly _lifetime = new AbortController();

  constructor(opts: { root?: string } = {}) {
    this.root = opts.root ?? '';
  }

  private _signal(callerSignal?: AbortSignal): AbortSignal {
    const signals: AbortSignal[] = [this._lifetime.signal];
    if (callerSignal) signals.push(callerSignal);
    return anySignal(signals);
  }

  private resolveCommand(command: string): string {
    return command === 'git' ? getGitExecutable() : command;
  }

  realpath(path: string): Promise<string> {
    return fsRealpath(path);
  }

  /** Every detection re-reads the user's current PATH (login shell / Windows registry) into this process. */
  refreshShellEnv(): Promise<void> {
    return refreshUserPath();
  }

  async findWindowsCommandPaths(command: string, env?: Record<string, string>): Promise<string[] | null> {
    if (process.platform !== 'win32') return null;
    // 与 exec 同一份环境:找到的就是 exec 会跑的那个。
    return findWindowsCommandPaths(command, { env: env ?? buildExternalToolEnv(), cwd: this.root || undefined });
  }

  async findWindowsRegisteredPaths(registryKey: string, relativePath: string, env?: Record<string, string>): Promise<string[]> {
    if (process.platform !== 'win32') return [];
    return findWindowsRegisteredPaths(registryKey, relativePath, env ?? buildExternalToolEnv());
  }

  exec(command: string, args: string[] = [], opts: ExecContextOptions = {}): Promise<ExecResult> {
    const { timeout, maxBuffer } = opts;
    // 调用方给的那份是宿主算好的**完整**环境,照单全用(#5702);没给才回到通用外部工具环境。
    const env =
      opts.env ?? (command === 'git' ? buildNonInteractiveGitEnv() : buildExternalToolEnv());
    const resolved = this.resolveCommand(command);
    // Windows 的 `.cmd` / `.bat` / `.ps1` 壳不能裸执行(#5719):读壳、包壳、整树停都在 runProgram 那条线程里,❌ 在这条线程上读盘。
    if (opts.processGroup || isWindowsScript(resolved)) {
      return runProgram(resolved, args, {
        cwd: this.root || undefined,
        env,
        timeout,
        maxBuffer,
        signal: this._signal(opts.signal),
      });
    }
    return execFileAsync(resolved, args, {
      cwd: this.root || undefined,
      env,
      timeout,
      maxBuffer,
      signal: this._signal(opts.signal),
    }).catch((error: unknown) => {
      if (command === 'git' && isMissingGitExecutableError(error)) {
        throw missingGitExecutableError();
      }
      throw error;
    }) as Promise<ExecResult>;
  }

  execStreaming(
    command: string,
    args: string[],
    onChunk: (chunk: string) => boolean,
    opts: { signal?: AbortSignal } = {}
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const signal = this._signal(opts.signal);

      if (signal.aborted) {
        reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
        return;
      }

      const streamEnv = command === 'git' ? buildNonInteractiveGitEnv() : buildExternalToolEnv();
      let settled = false;
      const owned = spawnOwnedChild(this.resolveCommand(command), args, {
        cwd: this.root || undefined,
        env: streamEnv,
        onError: (error) => onChildError(error),
      });
      const child = owned.child;

      const onAbort = () => {
        if (settled) return;
        settled = true;
        const reason: unknown = signal.reason ?? new DOMException('Aborted', 'AbortError');
        owned.stop().then(() => reject(reason), reject);
      };
      signal.addEventListener('abort', onAbort, { once: true });

      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        if (settled) return;
        if (!onChunk(chunk)) {
          owned.kill();
        }
      });

      // spawn 失败,或停不下来的树。
      const onChildError = (err: Error): void => {
        signal.removeEventListener('abort', onAbort);
        if (!settled) {
          settled = true;
          reject(
            command === 'git' && isMissingGitExecutableError(err)
              ? missingGitExecutableError()
              : err
          );
        }
      };

      child.on('close', () => {
        signal.removeEventListener('abort', onAbort);
        if (!settled) {
          settled = true;
          resolve();
        }
      });
    });
  }

  dispose(): void {
    this._lifetime.abort();
  }
}
