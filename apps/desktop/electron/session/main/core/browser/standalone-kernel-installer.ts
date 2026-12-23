import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { execFile, spawn, windowsSystemProgram } from '@gugu/core/local/childProcess';
import { createJsonlReader } from '@gugu/core/local/jsonl.mjs';
import type { BrowserKernelProvider } from '@shared/browser-kernel';
import { installerEnvironment } from '../../../../foundation/egress/installer';
import { log } from '@main/lib/logger';
import { appsService } from '../apps/apps-root';

/**
 * The standalone engine is Chrome for Testing, downloaded by the Computer Use App's installer
 * (`program/lib/install-browser.mjs`, Computer Use 0.6.0): it pins each platform's archive by sha256 and checks it
 * before the folder is used. Gugu runs it on its own Node with the egress proxy, reads one JSON object per stdout line,
 * and never downloads Chrome itself.
 * Before moving to a new Chrome for Testing build, run the standalone Chrome regressions with it by hand
 * (`GUGU_TEST_CHROMIUM=<its chrome> pnpm exec vitest run --project session-main --no-file-parallelism` on
 * standalone-profile.real-chrome.test.ts and standalone-ime.real-chrome.test.ts): CI runs them only on the build its
 * Playwright image pins. The first pins the cookie key histogram (standalone-cookie-key.ts) that a new build may rename.
 */
const ENGINE_APP_ID = 'computer-use';
const INSTALLER = ['program', 'lib', 'install-browser.mjs'];
/** The installer's first download host: the proxy route is chosen for it, as for Gugu's other installers. */
const DOWNLOAD_ORIGIN = 'https://cdn.npmmirror.com';

export type StandaloneKernelAsset = { version: string; revision: string; bytes: number; sha256: string };
export type StandaloneKernelProgress = { stage: 'downloading' | 'installing'; receivedBytes: number; totalBytes: number };
export type StandaloneKernelInstallation = {
  version: string; revision: string; directory: string; executablePath: string; sha256: string; installedBytes: number;
};

const pin = z.string().regex(/^[0-9a-f]{64}$/);
const size = z.number().int().positive();
const version = { browserVersion: z.string().min(1), revision: z.string().regex(/^\d+$/), sha256: pin };
const installerLine = z.union([
  z.object({ event: z.literal('info'), supported: z.literal(true), ...version, archiveBytes: size }),
  z.object({ event: z.literal('info'), supported: z.literal(false), reason: z.string() }),
  z.object({ event: z.literal('progress'), phase: z.literal('download'), receivedBytes: z.number().int().nonnegative(), totalBytes: size }),
  z.object({ event: z.literal('progress'), phase: z.enum(['extract', 'verify']) }),
  z.object({ event: z.literal('retry'), url: z.string(), code: z.string(), message: z.string() }),
  z.object({ event: z.literal('done'), ...version, directory: z.string(), executablePath: z.string(), diskBytes: size, alreadyInstalled: z.boolean() }),
  z.object({ event: z.literal('error'), code: z.string(), message: z.string() }),
]);
type InstallerLine = z.infer<typeof installerLine>;

export class StandaloneInstallerError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

/** Where the installer is, or why there is none. */
export function engineInstaller(): { provider: BrowserKernelProvider; program: string | null; digest?: string } {
  const apps = appsService();
  if (!apps.isInstalled(ENGINE_APP_ID)) return { provider: 'missing', program: null };
  if (!apps.isEnabled(ENGINE_APP_ID)) return { provider: 'disabled', program: null };
  // Versions before 0.6.0 do not ship it.
  const { rootDir, manifestDigest } = apps.get(ENGINE_APP_ID);
  const program = path.join(rootDir, ...INSTALLER);
  return existsSync(program) ? { provider: 'ready', program, digest: manifestDigest } : { provider: 'outdated', program: null };
}

/** The installer may also spawn Windows utilities. */
function stopInstaller(pid: number | undefined): void {
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    execFile(windowsSystemProgram('taskkill.exe'), ['/PID', String(pid), '/T', '/F'], (error) => {
      if (error) log.warn('Could not stop the Computer Use installer', { pid, error: String(error) });
    });
  }
  else {
    try { process.kill(pid, 'SIGTERM'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') log.warn('Could not stop browser installer', { error: String(error) }); }
  }
}

async function run(program: string, args: string[], options: { signal?: AbortSignal; beforeSpawn?(): void; line?(line: InstallerLine): void } = {}): Promise<InstallerLine> {
  const env = { ...(args[0] === 'install' ? await installerEnvironment(DOWNLOAD_ORIGIN, process.env) : process.env), ELECTRON_RUN_AS_NODE: '1' };
  options.signal?.throwIfAborted();
  options.beforeSpawn?.();
  // The installer runs only when `argv[1]` equals its own module path, which Node has resolved through links: given
  // a path with a link in it, it would exit 0 having done nothing.
  const script = realpathSync(program);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let last: InstallerLine | null = null;
    let stderr = '';
    let failure: Error | undefined;
    let escalation: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      if (child.exitCode !== null || child.signalCode !== null || escalation) return;
      stopInstaller(child.pid);
      if (process.platform !== 'win32') {
        escalation = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        }, 1_000);
        escalation.unref();
      }
    };
    const fail = (error: Error) => {
      if (failure) return;
      failure = error;
      stop();
    };
    const reader = createJsonlReader({
      input: child.stdout!,
      onLine: (text: string) => {
        if (failure) return;
        try {
          last = installerLine.parse(JSON.parse(text));
          options.line?.(last);
        } catch { fail(new Error('Invalid Computer Use installer output')); }
      },
      onError: fail,
    });
    child.stderr!.on('data', (chunk) => { stderr = (stderr + String(chunk)).slice(-2000); });
    options.signal?.addEventListener('abort', stop, { once: true });
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(escalation);
      reader.close();
      options.signal?.removeEventListener('abort', stop);
      const result = last as InstallerLine | null;
      if (failure) reject(failure);
      else if (options.signal?.aborted) reject(options.signal.reason);
      else if (result?.event === 'error') reject(new StandaloneInstallerError(result.code, result.message));
      else if (code !== 0 || !result) reject(new Error(`The Computer Use installer exited with ${code}: ${stderr.trim()}`));
      else resolve(result);
    });
  });
}

/** What this computer would download, without downloading; null where Chrome for Testing has no build. */
export async function readStandaloneKernelAsset(program: string, timeoutMs = 5_000): Promise<StandaloneKernelAsset | null> {
  const signal = AbortSignal.timeout(timeoutMs);
  const line = await run(program, ['info'], { signal });
  if (line.event !== 'info') throw new Error(`The Computer Use installer answered ${line.event} to info`);
  if (!line.supported) return null;
  return { version: line.browserVersion, revision: line.revision, bytes: line.archiveBytes, sha256: line.sha256 };
}

export async function installStandaloneKernel(input: {
  program: string; root: string; asset: StandaloneKernelAsset; signal: AbortSignal; progress(value: StandaloneKernelProgress): void; beforeSpawn?(): void;
}): Promise<StandaloneKernelInstallation> {
  const line = await run(input.program, ['install', '--dir', input.root], {
    signal: input.signal, beforeSpawn: input.beforeSpawn,
    line: (value) => {
      if (value.event === 'retry') {
        input.progress({ stage: 'downloading', receivedBytes: 0, totalBytes: input.asset.bytes });
      } else if (value.event === 'progress') {
        input.progress(value.phase === 'download'
          ? { stage: 'downloading', receivedBytes: value.receivedBytes, totalBytes: value.totalBytes }
          : { stage: 'installing', receivedBytes: input.asset.bytes, totalBytes: input.asset.bytes });
      }
    },
  });
  if (line.event !== 'done') throw new Error(`The Computer Use installer answered ${line.event} to install`);
  // The installer checks the archive; this only catches a contract mismatch between its answer and its own pin.
  if (line.sha256 !== input.asset.sha256 || line.revision !== input.asset.revision || line.browserVersion !== input.asset.version) {
    throw new Error(`The Computer Use installer installed ${line.revision} (${line.sha256}), not the pinned ${input.asset.revision}`);
  }
  if (!path.isAbsolute(line.directory) || !path.isAbsolute(line.executablePath)
    || path.resolve(line.directory) !== path.resolve(input.root, 'chromium-' + line.revision)
    || !path.resolve(line.executablePath).startsWith(path.resolve(line.directory) + path.sep)) {
    throw new Error(`The Computer Use installer installed outside ${input.root}`);
  }
  return {
    version: line.browserVersion, revision: line.revision, directory: line.directory, executablePath: line.executablePath,
    sha256: line.sha256, installedBytes: line.diskBytes,
  };
}
