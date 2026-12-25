import { describe, expect, it } from 'vitest';
import { hardenGitArgs } from './git-env';

describe('hardenGitArgs', () => {
  it('keeps a submodule from running its own config on a status Gugu runs by itself', () => {
    expect(hardenGitArgs(['--no-optional-locks', 'status', '--porcelain=v2', '-z', '-uall']))
      .toEqual(['--no-optional-locks', 'status', '--ignore-submodules=dirty', '--porcelain=v2', '-z', '-uall']);
    expect(hardenGitArgs(['status'])).toEqual(['status', '--ignore-submodules=dirty']);
  });

  it('keeps a diff from running a submodule, an external driver or a textconv', () => {
    expect(hardenGitArgs(['diff', '--numstat', '-z', '--cached']))
      .toEqual(['diff', '--ignore-submodules=dirty', '--no-ext-diff', '--no-textconv', '--numstat', '-z', '--cached']);
  });

  it('adds nothing twice (a diff that already names some of the flags)', () => {
    expect(hardenGitArgs(['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--end-of-options', 'a...HEAD']))
      .toEqual(['diff', '--ignore-submodules=dirty', '--no-color', '--no-ext-diff', '--no-textconv', '--end-of-options', 'a...HEAD']);
  });

  it('reads past the globals that take a value to find the subcommand', () => {
    expect(hardenGitArgs(['-C', '/repo', '-c', 'core.pager=cat', 'status', '-z']))
      .toEqual(['-C', '/repo', '-c', 'core.pager=cat', 'status', '--ignore-submodules=dirty', '-z']);
  });

  it('leaves other commands alone', () => {
    for (const args of [['diff-tree', '--numstat', '-r', 'HEAD'], ['ls-files', '-z'], ['rev-parse', 'HEAD'], ['commit', '-m', 'x'], ['symbolic-ref', '--short', 'HEAD']]) {
      expect(hardenGitArgs(args)).toEqual(args);
    }
  });
});
