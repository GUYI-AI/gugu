import { describe, expect, it } from 'vitest';
import { branchNameOf, isBranchName } from './local-branch';

describe('a new branch name', () => {
  it('turns spaces into hyphens as typed', () => {
    expect(branchNameOf('count  note')).toBe('count-note');
  });

  it('is what git takes', () => {
    for (const name of ['feature', 'fix/login-2', '修复-登录']) expect(isBranchName(name), name).toBe(true);
    for (const name of ['', '-x', '/x', 'x/', '.x', 'x.', 'x.lock', 'a..b', 'a//b', 'a/.b', 'a@{b', 'a~1', 'a^', 'a:b', 'a?', 'a*', 'a[0]', 'a\\b']) {
      expect(isBranchName(name), name).toBe(false);
    }
  });
});
