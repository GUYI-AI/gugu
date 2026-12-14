import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// A read that did not happen (out of descriptors, an I/O error) is no answer about the disk: thrown, not cached, read again.
const fail = vi.hoisted(() => ({ readFile: 0, realpath: 0 }));
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  const emfile = () => Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' });
  return {
    ...fs,
    readFile: (async (...args: Parameters<typeof fs.readFile>) => { if (fail.readFile > 0) { fail.readFile -= 1; throw emfile(); } return fs.readFile(...args); }) as typeof fs.readFile,
    realpath: (async (...args: Parameters<typeof fs.realpath>) => { if (fail.realpath > 0) { fail.realpath -= 1; throw emfile(); } return fs.realpath(...args); }) as typeof fs.realpath,
  };
});
const { findRepoRoot, resetRepoRootCache } = await import('./repo-root');
const { canonicalPathAsync } = await import('@gugu/session-core/files');

let base: string;
beforeEach(() => { resetRepoRootCache(); fail.readFile = 0; fail.realpath = 0; base = mkdtempSync(join(tmpdir(), 'repo-root-transient-')); });
afterEach(() => { rmSync(base, { recursive: true, force: true }); });

it('a worktree marker that could not be read is not taken for a root, nor kept: the next ask reads it', async () => {
  const repo = join(base, 'repo'), worktree = join(base, 'wt');
  mkdirSync(join(repo, '.git', 'worktrees', 'wt'), { recursive: true });
  mkdirSync(worktree);
  writeFileSync(join(worktree, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'wt')}\n`);
  fail.readFile = 1;
  await expect(findRepoRoot(worktree)).rejects.toMatchObject({ code: 'EMFILE' });
  await expect(findRepoRoot(worktree)).resolves.toBe(repo);
});

it('a folder whose real path could not be read is thrown, not walked up past (a link would be left unresolved)', async () => {
  const real = join(base, 'real'), link = join(base, 'link');
  mkdirSync(real);
  symlinkSync(real, link);
  fail.realpath = 1;
  await expect(canonicalPathAsync(join(link, 'gone'))).rejects.toMatchObject({ code: 'EMFILE' });
  await expect(canonicalPathAsync(join(link, 'gone')), 'absent: as named, under the real folder').resolves.toBe(join(realpathSync(real), 'gone'));
});
