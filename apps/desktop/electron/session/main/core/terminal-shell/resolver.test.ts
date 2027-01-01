import { describe, expect, it } from 'vitest';
import { findWindowsGitBash, resolveTerminalShell } from './resolver';

// The lookup is synchronous on the main thread; a PATH entry on a network share that does not answer blocked it for
// 20.3 s in a Windows CPU profile.
describe('resolveTerminalShell on Windows', () => {
  it('skips WSL launchers even when they exist and finds a later portable Git Bash', () => {
    const Path = 'C:\\Windows\\System32;C:\\Windows\\Sysnative;C:\\Windows\\SysWOW64';
    expect(findWindowsGitBash({ Path }, () => true)).toBeUndefined();
    expect(findWindowsGitBash({ Path: Path + ';D:\\PortableGit\\bin' }, () => true)).toBe('D:\\PortableGit\\bin\\bash.exe');
  });

  it('never stats a PATH entry on a network share', async () => {
    const touched: string[] = [];
    const installed = 'C:\\Tools\\pwsh.exe';
    const profile = await resolveTerminalShell({
      intent: 'pwsh',
      target: { kind: 'local', platform: 'win32', env: { PATH: '\\\\10.255.255.1\\tools\\bin;"\\\\nas-gone\\share\\bin";C:\\Tools', PATHEXT: '.EXE' } },
      fileExists: (candidate) => { touched.push(candidate); return candidate === installed; },
      readDirNames: () => [],
    });
    expect(profile.executable).toBe(installed);
    expect(touched.filter((candidate) => /^"?\\\\/.test(candidate))).toEqual([]);
  });

  it('still searches a local long-path PATH entry', async () => {
    const installed = '\\\\?\\C:\\Tools\\pwsh.exe';
    const profile = await resolveTerminalShell({
      intent: 'pwsh',
      target: { kind: 'local', platform: 'win32', env: { PATH: '\\\\?\\C:\\Tools', PATHEXT: '.EXE' } },
      fileExists: (candidate) => candidate === installed,
      readDirNames: () => [],
    });
    expect(profile.executable).toBe(installed);
  });
});
