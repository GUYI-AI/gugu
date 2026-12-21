import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, windowsSystemProgram } from '@gugu/core/local/childProcess';
import { parseRegExportValue } from '@gugu/core/local/windowsRegistry';
import { MAC_DEVELOPER_TOOL_STUBS } from '@gugu/session-core/deps/runtime';

function readGitForWindowsInstallPath(env: NodeJS.ProcessEnv): string | null {
  const reg = windowsSystemProgram('reg.exe', env);
  for (const root of ['HKLM', 'HKCU']) {
    // `reg query` prints in the console code page: decoded as UTF-8, a non-ASCII install path (GBK
    // on zh-CN) came back garbled, and its localized "key not found" error leaked onto our stderr.
    // `reg export` writes UTF-16LE regardless, and piped stdio keeps a missing key quiet (#5670).
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gugu-reg-'));
    try {
      const file = path.join(dir, 'git-for-windows.reg');
      execFileSync(reg, ['export', `${root}\\SOFTWARE\\GitForWindows`, file, '/y'], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const installPath = parseRegExportValue(fs.readFileSync(file, 'utf16le'), 'InstallPath')?.value;
      if (installPath) return installPath;
    } catch {
      // The key is absent when Git for Windows is not installed for this scope.
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  return null;
}

/** `xcode-select -p`: the macOS developer directory the `/usr/bin` stubs forward to; null when none is selected. */
function readMacDeveloperDir(env: NodeJS.ProcessEnv): string | null {
  try {
    return execFileSync('xcode-select', ['-p'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

export function resolveGitBin(
  env: NodeJS.ProcessEnv = process.env,
  gitForWindowsInstallPath = readGitForWindowsInstallPath,
  macDeveloperDir = readMacDeveloperDir,
  platform: NodeJS.Platform = process.platform
): string {
  const registeredGit =
    platform === 'win32' ? gitForWindowsInstallPath(env) : null;
  const windowsGit =
    platform === 'win32'
      ? [env.ProgramW6432, env.ProgramFiles, env['ProgramFiles(x86)']]
          .filter(Boolean)
          .map((directory) => path.join(directory as string, 'Git', 'cmd', 'git.exe'))
      : [];
  const candidates = [
    (env.GIT_PATH || '').trim(),
    registeredGit && path.join(registeredGit, 'cmd', 'git.exe'),
    ...windowsGit,
    '/opt/homebrew/bin/git',
    '/usr/local/bin/git',
    '/usr/bin/git',
  ].filter(Boolean) as string[];
  // @@@mac-git-stub - without the developer tools, macOS's /usr/bin/git fails and opens the system install prompt
  // (MAC_DEVELOPER_TOOL_STUBS). It is never run here: it stands for the developer directory's git, and when that is
  // missing the result is that missing path, so a spawn fails as "Git is not installed" (ENOENT), ❌ falls back to
  // `git`, which PATH resolves to the stub again.
  let missingStubTarget: string | null = null;
  for (const p of candidates) {
    try {
      if (!fs.existsSync(p)) continue;
      if (platform !== 'darwin' || !MAC_DEVELOPER_TOOL_STUBS.has(p)) return p;
      const target = path.posix.join(macDeveloperDir(env) ?? '/Library/Developer/CommandLineTools', p);
      if (fs.existsSync(target)) return p;
      missingStubTarget ??= target;
    } catch {}
  }
  // @@@windows-git-no-bare-name - on Windows, no git at a fixed location reads as the first one, missing: Node's spawn
  // searches PATH for a bare `git` synchronously on the main thread, and a PATH entry on a network share that does not
  // answer held it 16 s per spawn in a CPU profile. A missing absolute path fails at once as "Git is not installed";
  // a git found only on PATH arrives through the dependency probe's override.
  return missingStubTarget ?? windowsGit[0] ?? 'git';
}

/**
 * Initial fallback path for Git before the host dependency probe completes.
 * @@@git-no-sync-path-walk - no PATH search here: this runs when the module loads, on the main thread, and a sync
 * stat of a PATH entry on a network share that does not answer blocks until the SMB timeout (50.6 s in one CPU
 * profile on Windows, the event loop stopped). The dependency probe searches PATH asynchronously and sets the
 * override (`setGitExecutableOverride`); until then a git found only on PATH runs as `git`.
 */
const GIT_EXECUTABLE = resolveGitBin();

let localGitExecutableOverride: string | null = null;
const remoteGitExecutableOverrides = new Map<string, string>();

export function setGitExecutableOverride(executable: string | null, connectionId?: string): void {
  if (connectionId) {
    if (executable) remoteGitExecutableOverrides.set(connectionId, executable);
    else remoteGitExecutableOverrides.delete(connectionId);
    return;
  }

  localGitExecutableOverride = executable;
}

/** Current Git executable selected by the host dependency system, with startup fallback. */
export function getGitExecutable(connectionId?: string): string {
  if (connectionId) return remoteGitExecutableOverrides.get(connectionId) ?? 'git';
  return localGitExecutableOverride ?? GIT_EXECUTABLE;
}

export function isMissingGitExecutableError(error: unknown): boolean {
  const err = error as NodeJS.ErrnoException | undefined;
  return (
    err?.code === 'ENOENT' &&
    (err.path === 'git' || err.path === GIT_EXECUTABLE || err.path === localGitExecutableOverride)
  );
}

export function missingGitExecutableError(): Error {
  return new Error(
    'Git is not installed or 咕咕 cannot find it. Install Git, then restart 咕咕.'
  );
}
