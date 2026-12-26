import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createGitExec, hardenGitArgs } from './git-env';

describe('hardenGitArgs', () => {
  it('keeps a submodule from running its own config on a status Gugu runs by itself', () => {
    expect(hardenGitArgs(['--no-optional-locks', 'status', '--porcelain=v2', '-z', '-uall']))
      .toEqual(['-c', 'core.hooksPath=/dev/null', '--no-optional-locks', 'status', '--ignore-submodules=dirty', '--porcelain=v2', '-z', '-uall']);
    expect(hardenGitArgs(['status'])).toEqual(['-c', 'core.hooksPath=/dev/null', 'status', '--ignore-submodules=dirty']);
  });

  it('keeps a diff from running a submodule, an external driver or a textconv', () => {
    expect(hardenGitArgs(['diff', '--numstat', '-z', '--cached']))
      .toEqual(['-c', 'core.hooksPath=/dev/null', 'diff', '--ignore-submodules=dirty', '--no-ext-diff', '--no-textconv', '--numstat', '-z', '--cached']);
  });

  it('adds nothing twice (a diff that already names some of the flags)', () => {
    expect(hardenGitArgs(['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--end-of-options', 'a...HEAD']))
      .toEqual(['-c', 'core.hooksPath=/dev/null', 'diff', '--ignore-submodules=dirty', '--no-color', '--no-ext-diff', '--no-textconv', '--end-of-options', 'a...HEAD']);
  });

  it('reads past the globals that take a value to find the subcommand', () => {
    expect(hardenGitArgs(['-C', '/repo', '-c', 'core.pager=cat', 'status', '-z']))
      .toEqual(['-c', 'core.hooksPath=/dev/null', '-C', '/repo', '-c', 'core.pager=cat', 'status', '--ignore-submodules=dirty', '-z']);
  });

  it('leaves what a person starts alone', () => {
    for (const args of [['commit', '-m', 'x'], ['push'], ['pull'], ['switch', 'main'], ['merge', '--ff-only', '@{upstream}'], ['add', '-A'], ['clone', 'url', 'to']]) {
      expect(hardenGitArgs(args)).toEqual(args);
    }
  });

  it('in a project a sandbox has run in, goes into no submodule, writes nothing for a read and takes large files from the LFS server only', () => {
    const hardened = (...args: string[]) => hardenGitArgs(args, true);
    const lfs = ['-c', 'lfs.customtransfer.lfs-standalone-file.path=false'];
    expect(hardened('fetch', 'origin')).toEqual(['-c', 'core.hooksPath=/dev/null', ...lfs, 'fetch', '--no-recurse-submodules', 'origin']);
    expect(hardened('pull')).toEqual([...lfs, 'pull', '--no-recurse-submodules']);
    expect(hardened('add', '-A')).toEqual([...lfs, '-c', 'core.fsmonitor=false', 'add', '-A']);
    expect(hardened('status')).toEqual(['-c', 'core.hooksPath=/dev/null', ...lfs, '--no-optional-locks', 'status', '--ignore-submodules=dirty']);
    expect(hardened('diff').slice(0, 6)).toEqual(['-c', 'core.hooksPath=/dev/null', ...lfs, '-c', 'diff.autoRefreshIndex=false']);
    expect(hardened('commit', '-m', 'x')).toEqual([...lfs, 'commit', '-m', 'x']);
  });

  it('runs a project\'s hooks for a commit, and none for the fetch and status Gugu runs by itself', async () => {
    const root = await mkdtemp(join(tmpdir(), 'git-hooks-'));
    try {
      const [origin, project, ran] = [join(root, 'origin'), join(root, 'project'), join(root, 'ran')];
      const git = createGitExec({ cwd: project, env: { GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@a', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@a' } });
      const hooks = async () => (await readFile(ran, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean);
      for (const folder of [origin, project]) { await mkdir(folder); await git.withCwd(folder).exec(['init', '-b', 'main']); }
      await git.withCwd(origin).exec(['commit', '--allow-empty', '-m', 'one']);
      await mkdir(join(project, '.husky'));
      for (const hook of ['pre-commit', 'reference-transaction', 'post-index-change']) await writeFile(join(project, '.husky', hook), `#!/bin/sh\necho ${hook} >> '${ran}'\n`, { mode: 0o755 });
      await git.exec(['config', 'core.hooksPath', '.husky']);
      await git.exec(['remote', 'add', 'origin', origin]);
      await git.exec(['fetch', 'origin']);
      await git.exec(['status', '--porcelain']);
      expect((await git.exec(['rev-parse', 'origin/main'])).stdout).toMatch(/^[0-9a-f]{40}/);
      expect(await hooks()).toEqual([]);
      await git.exec(['commit', '--allow-empty', '-m', 'two']);
      expect(await hooks()).toContain('pre-commit');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
