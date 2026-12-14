import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// The process's descriptors, as the disk sees them: past `limit` reads in flight, a read fails with EMFILE.
const descriptors = vi.hoisted(() => ({ inFlight: 0, most: 0, limit: Infinity, failing: null as string | null }));
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  const held = <A extends unknown[], R>(read: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
    if (descriptors.inFlight >= descriptors.limit) throw Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' });
    if (descriptors.failing && String(args[0]).startsWith(descriptors.failing)) throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
    descriptors.inFlight += 1;
    descriptors.most = Math.max(descriptors.most, descriptors.inFlight);
    try { return await read(...args); } finally { descriptors.inFlight -= 1; }
  };
  return { ...fs, stat: held(fs.stat), readFile: held(fs.readFile), realpath: held(fs.realpath) };
});
const { localGroupsOf } = await import('./local-session-group');
const { resetRepoRootCache } = await import('./repo-root');

// @@@groups-off-loop - the history list groups every local transcript by its folder's repository. Measured on a real disk:
// 6,000 transcripts in 30 repositories × 20 folders, every third repository's folders reached through a worktree.

let base: string;
beforeEach(() => { resetRepoRootCache(); Object.assign(descriptors, { inFlight: 0, most: 0, limit: Infinity, failing: null }); base = mkdtempSync(join(tmpdir(), 'session-groups-')); });
afterEach(() => { rmSync(base, { recursive: true, force: true }); });

function disk() {
  const folders: string[] = [];
  const repos: string[] = [];
  for (let r = 0; r < 30; r++) {
    const repo = join(base, `repo-${r}`);
    mkdirSync(join(repo, '.git', 'worktrees', 'wt'), { recursive: true });
    repos.push(repo);
    const worktree = join(base, `wt-${r}`);
    if (r % 3 === 0) { mkdirSync(worktree); writeFileSync(join(worktree, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'wt')}\n`); }
    for (let f = 0; f < 20; f++) {
      const folder = join(r % 3 === 0 ? worktree : repo, 'src', `part-${f}`);
      mkdirSync(folder, { recursive: true });
      folders.push(folder);
    }
  }
  return { folders, repos };
}

it('groups 6,000 transcripts in 600 folders by repository without holding the event loop', async () => {
  const { folders, repos } = disk();
  const rows = Array.from({ length: 6_000 }, (_, i) => folders[i % folders.length]!);
  let last = performance.now(), held = 0;
  const ticks = setInterval(() => { const now = performance.now(); held = Math.max(held, now - last); last = now; }, 1);
  const groupOf = await localGroupsOf([], [...rows, null]);
  for (const pass of [rows, rows]) for (const row of pass) groupOf(row); // the counts and the buckets, as collect does
  held = Math.max(held, performance.now() - last); // the stretch since the last tick, up to now
  clearInterval(ticks);
  expect(held, `longest event-loop hold ${held.toFixed(1)} ms (dev, synchronous: ~229 ms on aibox)`).toBeLessThan(100);
  expect(groupOf(folders[20]!)).toEqual({ key: realpathSync(repos[1]!), label: null });
  expect(groupOf(folders[0]!), 'a worktree folder is its main repository\'s').toEqual({ key: realpathSync(repos[0]!), label: null });
  expect(groupOf(null)).toEqual({ key: null, label: null });
  expect(() => groupOf(join(base, 'never-asked'))).toThrow('was not grouped');
});

it('600 worktrees, each its own marker, with 256 descriptors: every one grouped to its repository, reads in flight bounded', async () => {
  const repos = Array.from({ length: 30 }, (_, r) => join(base, `main-${r}`));
  const worktrees = Array.from({ length: 600 }, (_, w) => {
    const repo = repos[w % repos.length]!, worktree = join(base, `worktree-${w}`);
    mkdirSync(join(repo, '.git', 'worktrees', `wt-${w}`), { recursive: true });
    mkdirSync(worktree);
    writeFileSync(join(worktree, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', `wt-${w}`)}\n`);
    return worktree;
  });
  descriptors.limit = 256;
  const groupOf = await localGroupsOf([], worktrees);
  expect(worktrees.map(worktree => groupOf(worktree).key)).toEqual(worktrees.map((_, w) => realpathSync(repos[w % repos.length]!)));
  expect(descriptors.most).toBeLessThanOrEqual(16);
});

it('one folder that cannot be read (EIO) stands by itself, said; the rest group as ever, and the next request reads it again', async () => {
  const { folders, repos } = disk();
  const broken = folders[25]!;
  descriptors.failing = broken;
  const groupOf = await localGroupsOf([], folders);
  expect(groupOf(broken)).toEqual({ key: broken, label: null, failed: 'EIO' });
  expect(folders.filter(folder => folder !== broken).map(folder => groupOf(folder).key))
    .toEqual(folders.filter(folder => folder !== broken).map((_, i, rest) => realpathSync(repos[Math.floor(folders.indexOf(rest[i]!) / 20)]!)));
  descriptors.failing = null;
  expect((await localGroupsOf([], [broken]))(broken), 'not kept: read again').toEqual({ key: realpathSync(repos[1]!), label: null });
});

it('a list grouped once, refreshed while one folder cannot be read, then refreshed again: that folder alone stands by itself, then rejoins', async () => {
  const { folders, repos } = disk();
  const broken = folders[45]!, its = realpathSync(repos[2]!);
  expect((await localGroupsOf([], folders))(broken)).toEqual({ key: its, label: null });
  descriptors.failing = broken;
  resetRepoRootCache(); // a refresh past the cache's minute: the folder is read again
  const refreshed = await localGroupsOf([], folders);
  expect(refreshed(broken)).toEqual({ key: broken, label: null, failed: 'EIO' });
  expect(refreshed(folders[46]!), 'its neighbours keep their repository').toEqual({ key: its, label: null });
  descriptors.failing = null;
  expect((await localGroupsOf([], folders))(broken)).toEqual({ key: its, label: null });
});

