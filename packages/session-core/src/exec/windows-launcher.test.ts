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

describe('findWindowsCommandPaths with a PATH directory that does not answer', () => {
  // A network share that is down: stat hangs until the SMB timeout (8–21 s measured, `where` 143 s).
  const hangs = '\\\\10.255.255.1\\tools\\bin';
  const installed = 'C:\\Users\\tester\\.gugu\\agents\\mise-bin\\codex.cmd';
  const env = { PATH: `${hangs};C:\\Windows\\System32;C:\\Users\\tester\\.gugu\\agents\\mise-bin`, PATHEXT: '.EXE;.CMD' };
  const never = () => new Promise<boolean>(() => {});

  it('finds the program in the directories that answer, skipping the share', async () => {
    const started = Date.now();
    const found = await findWindowsCommandPaths('codex', {
      env,
      timeoutMs: 50,
      isDirectory: (directory) => (directory === hangs ? never() : true),
      isFile: (candidate) => candidate === installed,
    });
    expect(found).toEqual([installed]);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('reports an unfinished lookup, not an empty "not installed" answer', async () => {
    await expect(findWindowsCommandPaths('codex', {
      env,
      timeoutMs: 50,
      isDirectory: (directory) => (directory === hangs ? never() : true),
      isFile: () => false,
    })).rejects.toMatchObject({ name: 'PathLookupIncompleteError', unanswered: [hangs] });
  });

  it('remembers a share that answered "not there" only after the deadline, so the next lookup is a definite answer', async () => {
    const slow = '\\\\192.0.2.10\\tools\\bin';
    let asked = 0;
    const options = {
      env: { PATH: `${slow};C:\\Windows\\System32`, PATHEXT: '.EXE;.CMD' },
      timeoutMs: 30,
      isDirectory: (directory: string) => {
        if (directory !== slow) return true;
        asked += 1;
        return new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 80));
      },
      isFile: () => false,
    };
    await expect(findWindowsCommandPaths('qwen', options)).rejects.toMatchObject({ name: 'PathLookupIncompleteError' });
    await new Promise((resolve) => setTimeout(resolve, 120));
    await expect(findWindowsCommandPaths('qwen', options)).resolves.toEqual([]);
    expect(asked).toBe(1);
  });
});
