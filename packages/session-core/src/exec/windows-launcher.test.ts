import { describe, expect, it } from 'vitest';
import { findWindowsCommandPaths, planDirectSpawn } from './windows-launcher';

const win = { platform: 'win32' as const, env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' }, readShim: () => null };

describe('planDirectSpawn through cmd.exe', () => {
  it('keeps every argument inside its quotes and neutralises %VAR%', () => {
    const plan = planDirectSpawn('C:\\Program Files\\x\\tool.cmd', ['x\\\\" --evil', 'a&b', '%PATH%'], win);
    expect(plan.args.slice(0, 5)).toEqual(['/d', '/e:on', '/v:off', '/s', '/c']);
    expect(plan.args[5]).toBe(
      '""C:\\Program Files\\x\\tool.cmd" "x\\\\\\\\"" --evil" "a&b" "%%cd:~,%PATH%%cd:~,%""'
    );
    expect(plan.spawnOverrides).toEqual({ windowsVerbatimArguments: true });
  });

  it('refuses line breaks, which cmd.exe cannot escape', () => {
    expect(() => planDirectSpawn('C:\\x\\tool.bat', ['a\r\nb'], win)).toThrow(/line breaks/);
  });
});

describe('findWindowsCommandPaths for a bare name', () => {
  it('looks only in absolute PATH directories, never in the current directory or a relative PATH entry', async () => {
    const installed = 'C:\\npm\\codex.cmd';
    const files = new Set(['C:\\repo\\codex.cmd', 'C:\\repo\\bin\\codex.cmd', installed]);
    const found = await findWindowsCommandPaths('codex', {
      cwd: 'C:\\repo',
      env: { PATH: 'bin;C:\\npm', PATHEXT: '.CMD' },
      isDirectory: () => true,
      isFile: (candidate) => files.has(candidate),
    });
    expect(found).toEqual([installed]);
  });
});
