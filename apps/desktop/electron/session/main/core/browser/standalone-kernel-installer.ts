import { existsSync } from 'node:fs';
import path from 'node:path';
import { execFile, spawn, windowsSystemProgram } from '@gugu/core/local/childProcess';
import { createJsonlReader } from '@gugu/core/local/jsonl.mjs';
import type { BrowserKernelProvider } from '@shared/browser-kernel';
import { installerEnvironment } from '../../../../foundation/egress/installer';
import { log } from '@main/lib/logger';
import { appsService } from '../apps/apps-root';

/**
 * The standalone engine is Chrome for Testing, downloaded by the Browser Use App's installer
 * (`program/lib/install-browser.mjs`, Browser Use 0.4.5): it pins each platform's archive by sha256 and checks it
 * before the folder is used. Gugu runs it on its own Node with the egress proxy, reads one JSON object per stdout line,
 * and never downloads Chrome itself.
 */
export const BROWSER_USE_APP_ID = 'browser-use';
const INSTALLER = ['program', 'lib', 'install-browser.mjs'];
/** The installer's first download host: the proxy route is chosen for it, as for Gugu's other installers. */
const DOWNLOAD_ORIGIN = 'https://cdn.npmmirror.com';

export type StandaloneKernelAsset = { version: string; revision: string; bytes: number; sha256: string };
export type StandaloneKernelProgress = { stage: 'downloading' | 'installing'; receivedBytes: number; totalBytes: number };
export type StandaloneKernelInstallation = {
  version: string; revision: string; directory: string; executablePath: string; sha256: string; installedBytes: number;
};

type InstallerLine =
  | { event: 'info'; supported: true; browserVersion: string; revision: string; archiveBytes: number; sha256: string }
  | { event: 'info'; supported: false; reason: string }
  | { event: 'progress'; phase: 'download'; receivedBytes: number; totalBytes: number }
  | { event: 'progress'; phase: 'extract' | 'verify' }
  | { event: 'retry'; url: string; code: string; message: string }
  | { event: 'done'; directory: string; executablePath: string; browserVersion: string; revision: string; sha256: string; diskBytes: number; alreadyInstalled: boolean }
  | { event: 'error'; code: string; message: string };

export class StandaloneInstallerError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

/** Where the installer is, or why there is none. */
export function browserUseInstaller(): { provider: BrowserKernelProvider; program: string | null } {
  const apps = appsService();
  if (!apps.isInstalled(BROWSER_USE_APP_ID)) return { provider: 'missing', program: null };
  if (!apps.isEnabled(BROWSER_USE_APP_ID)) return { provider: 'disabled', program: null };
  const program = path.join(apps.get(BROWSER_USE_APP_ID).rootDir, ...INSTALLER);
  return existsSync(program) ? { provider: 'ready', program } : { provider: 'outdated', program: null };
}

/** Windows: the installer forks a download child, so its whole tree ends; elsewhere it stops the child itself. */
function stopInstaller(pid: number | undefined): void {
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    execFile(windowsSystemProgram('taskkill.exe'), ['/PID', String(pid), '/T', '/F'], (error) => {
      if (error) log.warn('Could not stop the Browser Use installer', { pid, error: String(error) });
    });
  }
  else process.kill(pid, 'SIGTERM');
}

async function run(program: string, args: string[], options: { signal?: AbortSignal; line?(line: InstallerLine): void } = {}): Promise<InstallerLine> {
  const env = { ...await installerEnvironment(DOWNLOAD_ORIGIN, process.env), ELECTRON_RUN_AS_NODE: '1' };
  options.signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [program, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let last: InstallerLine | null = null;
    let stderr = '';
    createJsonlReader({
      input: child.stdout!,
      onLine: (text: string) => {
        last = JSON.parse(text) as InstallerLine;
        options.line?.(last);
      },
    });
    child.stderr!.on('data', (chunk) => { stderr = (stderr + String(chunk)).slice(-2000); });
    const stop = () => stopInstaller(child.pid);
    options.signal?.addEventListener('abort', stop, { once: true });
    child.on('error', reject);
    child.on('close', (code) => {
      options.signal?.removeEventListener('abort', stop);
      const result = last as InstallerLine | null;
      if (options.signal?.aborted) reject(options.signal.reason);
      else if (result?.event === 'error') reject(new StandaloneInstallerError(result.code, result.message));
      else if (code !== 0 || !result) reject(new Error(`The Browser Use installer exited with ${code}: ${stderr.trim()}`));
      else resolve(result);
    });
  });
}

/** What this computer would download, without downloading; null where Chrome for Testing has no build. */
export async function readStandaloneKernelAsset(program: string): Promise<StandaloneKernelAsset | null> {
  const line = await run(program, ['info']);
  if (line.event !== 'info') throw new Error(`The Browser Use installer answered ${line.event} to info`);
  if (!line.supported) return null;
  return { version: line.browserVersion, revision: line.revision, bytes: line.archiveBytes, sha256: line.sha256 };
}

export async function installStandaloneKernel(input: {
  program: string; root: string; asset: StandaloneKernelAsset; signal: AbortSignal; progress(value: StandaloneKernelProgress): void;
}): Promise<StandaloneKernelInstallation> {
  const line = await run(input.program, ['install', '--dir', input.root], {
    signal: input.signal,
    line: (value) => {
      if (value.event === 'progress') {
        input.progress(value.phase === 'download'
          ? { stage: 'downloading', receivedBytes: value.receivedBytes, totalBytes: value.totalBytes }
          : { stage: 'installing', receivedBytes: input.asset.bytes, totalBytes: input.asset.bytes });
      }
    },
  });
  if (line.event !== 'done') throw new Error(`The Browser Use installer answered ${line.event} to install`);
  // The installer checks the archive; this only catches a contract mismatch between its answer and its own pin.
  if (line.sha256 !== input.asset.sha256 || line.revision !== input.asset.revision) {
    throw new Error(`The Browser Use installer installed ${line.revision} (${line.sha256}), not the pinned ${input.asset.revision}`);
  }
  if (!path.resolve(line.directory).startsWith(path.resolve(input.root) + path.sep)) {
    throw new Error(`The Browser Use installer installed outside ${input.root}`);
  }
  return {
    version: line.browserVersion, revision: line.revision, directory: line.directory, executablePath: line.executablePath,
    sha256: line.sha256, installedBytes: line.diskBytes,
  };
}
