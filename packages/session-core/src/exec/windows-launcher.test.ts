import { describe, expect, it } from 'vitest';
import { planDirectSpawn } from './windows-launcher';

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
