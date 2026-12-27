import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, onTestFinished } from 'vitest';
import { ExecError, type BoundExec, type ExecOptions } from '../exec';
import { createGitExec } from './git-env';
import { readBranchState, runBranchAction } from './local-branches';

const execFileAsync = promisify(execFile);

async function temp(): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'gugu-local-branches-')));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function folder() {
  const root = await temp();
  const git = async (...args: string[]) => (await execFileAsync('git', args, { cwd: root })).stdout.trim();
  const write = (file: string, text: string, cwd = root) => writeFile(path.join(cwd, file), text);
  const commit = async (file: string, text: string) => {
    await write(file, text);
    await git('add', '-A');
    await git('commit', '-m', `edit ${file}`);
    return git('rev-parse', 'HEAD');
  };
  await git('init', '-b', 'main');
  await git('config', 'user.email', 'test@example.com');
  await git('config', 'user.name', 'Test');
  await commit('a.txt', 'one\n');
  const exec = createGitExec({ cwd: root });
  return { root, git, write, commit, exec };
}

/** `main` and `feature` both changed a.txt, so neither side merges into the other by itself. */
async function diverged() {
  const repo = await folder();
  await repo.git('switch', '-c', 'feature');
  await repo.commit('a.txt', 'feature\n');
  await repo.git('switch', 'main');
  await repo.commit('a.txt', 'main\n');
  await repo.git('switch', 'feature');
  return repo;
}

describe('switching and creating', () => {
  it('creates from HEAD and carries uncommitted changes along', async () => {
    const { exec, git, write } = await folder();
    await write('a.txt', 'edited\n');

    expect(await runBranchAction(exec, { kind: 'create', name: 'feature' })).toEqual({ ok: true, value: { switchedTo: 'feature', kept: false } });
    expect(await git('branch', '--show-current')).toBe('feature');
    expect(await git('status', '--porcelain')).toBe('M a.txt');
  });

  it('refuses a switch that would overwrite uncommitted work and names the files', async () => {
    const { exec, git, write, root } = await diverged();
    await write('a.txt', 'not committed\n');

    expect(await runBranchAction(exec, { kind: 'switch', name: 'main' })).toEqual({ ok: false, error: { type: 'overwrites', files: ['a.txt'] } });
    expect(await git('branch', '--show-current')).toBe('feature');
    expect(await readFile(path.join(root, 'a.txt'), 'utf8')).toBe('not committed\n');
  });

  it('says which folder has the branch asked for', async () => {
    const { exec, git } = await folder();
    const work = path.join(await temp(), 'work');
    await git('worktree', 'add', '-q', '-b', 'feature', work);

    expect(await runBranchAction(exec, { kind: 'switch', name: 'feature' })).toEqual({ ok: false, error: { type: 'elsewhere', branch: 'feature', path: work } });
  });

  it('tracks a branch that so far only the remote has', async () => {
    const origin = await folder();
    await origin.git('branch', 'theirs');
    const { exec, git } = await folder();
    await git('remote', 'add', 'origin', origin.root);
    await git('fetch', '-q', 'origin');

    expect((await runBranchAction(exec, { kind: 'switch', name: 'theirs' })).ok).toBe(true);
    expect(await git('rev-parse', '--abbrev-ref', 'HEAD@{upstream}')).toBe('origin/theirs');
  });
});

describe('what the page is told before a merge', () => {
  it('has nothing to merge on the base itself or on a branch without commits', async () => {
    const { exec, git } = await folder();
    const quiet = { ahead: false, conflicts: 0, elsewhere: null, lastCommit: { subject: 'edit a.txt' } };
    expect(await readBranchState(exec, 'main')).toMatchObject(quiet);
    await git('switch', '-c', 'feature');
    expect(await readBranchState(exec, 'main')).toMatchObject(quiet);
  });

  it('counts the files that conflict', async () => {
    const { exec } = await diverged();
    expect(await readBranchState(exec, 'main')).toMatchObject({ ahead: true, conflicts: 1 });
  });
});

describe('merging into the base', () => {
  it('fast-forwards, returns to the base and deletes the branch, pushed or not', async () => {
    const { exec, git, commit } = await folder();
    await git('switch', '-c', 'feature');
    await git('remote', 'add', 'origin', await temp());
    await git('update-ref', 'refs/remotes/origin/feature', 'HEAD');
    await git('branch', '--set-upstream-to=origin/feature');
    const head = await commit('b.txt', 'two\n');

    expect(await runBranchAction(exec, { kind: 'merge', base: 'main', deleteBranch: true })).toEqual({ ok: true, value: { switchedTo: 'main', kept: false } });
    expect(await git('rev-parse', 'HEAD')).toBe(head);
    expect(await git('branch', '--format=%(refname:short)')).toBe('main');
  });

  it('makes a merge commit when both sides moved, and keeps the branch when asked', async () => {
    const { exec, git, commit } = await folder();
    await git('config', 'merge.ff', 'only');
    await git('switch', '-c', 'feature');
    await commit('b.txt', 'two\n');
    await git('switch', 'main');
    await commit('c.txt', 'three\n');
    await git('switch', 'feature');

    expect(await runBranchAction(exec, { kind: 'merge', base: 'main', deleteBranch: false })).toEqual({ ok: true, value: { switchedTo: 'main', kept: false } });
    expect((await git('rev-list', '--parents', '-1', 'HEAD')).split(' ')).toHaveLength(3);
    expect(await git('branch', '--list', 'feature')).toContain('feature');
  });

  // git 2.34 (Ubuntu 22.04) exits 129 on `merge-tree --write-tree`.
  it('says git has to be updated when it cannot work the merge out first', async () => {
    const { exec, git } = await diverged();
    const before = await git('rev-parse', 'main', 'feature');
    const old: typeof exec = {
      ...exec,
      // Neither option exists there; `worktree list -z` came in 2.36.
      exec: (args, options) => (args.includes('merge-tree') || (args[0] === 'worktree' && args.includes('-z'))
        ? Promise.reject(new ExecError('git', args, 129, '', 'usage: git'))
        : exec.exec(args, options)),
    };

    expect(await runBranchAction(old, { kind: 'merge', base: 'main', deleteBranch: true })).toEqual({ ok: false, error: { type: 'old_git' } });
    expect(await git('branch', '--show-current')).toBe('feature');
    expect(await git('rev-parse', 'main', 'feature')).toBe(before);
  });

  it('comes back to the branch when git cannot merge the two at all', async () => {
    const { exec, git, commit } = await folder();
    await git('switch', '--orphan', 'unrelated');
    await commit('b.txt', 'two\n');

    const outcome = await runBranchAction(exec, { kind: 'merge', base: 'main', deleteBranch: true });
    expect(outcome).toMatchObject({ ok: false, error: { type: 'git_error' } });
    expect(await git('branch', '--show-current')).toBe('unrelated');
    expect(await git('status', '--porcelain')).toBe('');
  });

  it('leaves branch, commit and tree as they were when the merge conflicts', async () => {
    const { exec, git } = await diverged();
    const before = await git('rev-parse', 'main', 'feature');

    expect(await runBranchAction(exec, { kind: 'merge', base: 'main', deleteBranch: true })).toEqual({ ok: false, error: { type: 'conflicts', base: 'main', files: 1 } });
    expect(await git('branch', '--show-current')).toBe('feature');
    expect(await git('rev-parse', 'main', 'feature')).toBe(before);
    expect(await git('status', '--porcelain')).toBe('');
  });

  it('comes back to the branch when a commit hook refuses the merge', async () => {
    const { exec, git, commit, write, root } = await folder();
    await git('switch', '-c', 'feature');
    await commit('b.txt', 'two\n');
    await git('switch', 'main');
    await commit('c.txt', 'three\n');
    await git('switch', 'feature');
    await write('.git/hooks/pre-merge-commit', '#!/bin/sh\necho refused by hook >&2\nexit 1\n');
    await execFileAsync('chmod', ['+x', path.join(root, '.git/hooks/pre-merge-commit')]);
    const before = await git('rev-parse', 'main', 'feature');

    const result = await runBranchAction(exec, { kind: 'merge', base: 'main', deleteBranch: true });
    expect(result).toMatchObject({ ok: false, error: { type: 'git_error' } });
    expect(await git('branch', '--show-current')).toBe('feature');
    expect(await git('rev-parse', 'main', 'feature')).toBe(before);
    expect(await git('status', '--porcelain')).toBe('');
  });

  it('does not start with uncommitted changes', async () => {
    const { exec, git, commit, write } = await folder();
    await git('switch', '-c', 'feature');
    await commit('b.txt', 'two\n');
    await write('new.txt', 'untracked\n');

    expect(await runBranchAction(exec, { kind: 'merge', base: 'main', deleteBranch: true })).toEqual({ ok: false, error: { type: 'dirty' } });
    expect(await git('branch', '--show-current')).toBe('feature');
  });

  it('merges inside the worktree that has the base checked out, unless that one has edits', async () => {
    const { git, commit, write, root } = await folder();
    const work = path.join(await temp(), 'work');
    await git('worktree', 'add', '-q', '-b', 'feature', work);
    await write('b.txt', 'two\n', work);
    const exec = createGitExec({ cwd: work });
    await exec.exec(['add', '-A']);
    await exec.exec(['commit', '-m', 'two']);
    const merge = { kind: 'merge', base: 'main', deleteBranch: true } as const;

    await write('a.txt', 'being edited\n');
    expect(await readBranchState(exec, 'main')).toMatchObject({ elsewhere: root });
    expect(await runBranchAction(exec, merge)).toEqual({ ok: false, error: { type: 'elsewhere', branch: 'main', path: root } });

    await git('checkout', '--', 'a.txt');
    await write('untracked.txt', 'stays\n');
    expect(await readBranchState(exec, 'main')).toMatchObject({ elsewhere: null });
    expect(await runBranchAction(exec, merge)).toEqual({ ok: true, value: { switchedTo: null, kept: true } });
    expect(await git('show', 'main:b.txt')).toBe('two');
    expect(await readFile(path.join(root, 'b.txt'), 'utf8')).toBe('two\n');
    expect((await exec.exec(['branch', '--show-current'])).stdout.trim()).toBe('feature');
    await commit('d.txt', 'main still works\n');
  });
});

describe('back to the base after the pull request merged', () => {
  async function pushed() {
    const origin = await temp();
    const repo = await folder();
    await execFileAsync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
    await repo.git('remote', 'add', 'origin', origin);
    await repo.git('push', '-q', '-u', 'origin', 'main');
    await repo.git('switch', '-c', 'feature');
    const head = await repo.commit('b.txt', 'two\n');
    // The server squash-merges: main gets the same content in another commit.
    await repo.git('switch', 'main');
    await repo.commit('b.txt', 'two\n');
    await repo.git('commit', '--amend', '-m', 'squashed');
    await repo.git('push', '-q');
    const merged = await repo.git('rev-parse', 'HEAD');
    await repo.git('reset', '-q', '--hard', 'HEAD~1');
    await repo.git('switch', 'feature');
    return { ...repo, head, merged };
  }

  it('brings the base up to date and deletes a squashed branch', async () => {
    const { exec, git, head, merged } = await pushed();

    expect(await runBranchAction(exec, { kind: 'back', base: 'main', mergedHead: head, deleteBranch: true })).toEqual({ ok: true, value: { switchedTo: 'main', kept: false } });
    expect(await git('rev-parse', 'HEAD')).toBe(merged);
    expect(await git('branch', '--format=%(refname:short)')).toBe('main');
  });

  it('keeps a branch that has more than the pull request had', async () => {
    const { exec, git, commit, head } = await pushed();
    await commit('later.txt', 'after the pull request\n');

    expect(await runBranchAction(exec, { kind: 'back', base: 'main', mergedHead: head, deleteBranch: true })).toEqual({ ok: true, value: { switchedTo: 'main', kept: true } });
    expect(await git('branch', '--list', 'feature')).toContain('feature');
  });

  it('stays on the branch when the base cannot fast-forward', async () => {
    const { exec, git, commit, head } = await pushed();
    await git('switch', 'main');
    await commit('local.txt', 'only here\n');
    await git('switch', 'feature');

    expect((await runBranchAction(exec, { kind: 'back', base: 'main', mergedHead: head, deleteBranch: true })).ok).toBe(false);
    expect(await git('branch', '--show-current')).toBe('feature');
  });
});

/** `feature` committed files that `main` ignores, and the folder on `main` holds its own copies. */
async function ignoredHere() {
  const repo = await folder();
  const { git, write, commit, root } = repo;
  await commit('.gitignore', 'local.cfg\ncache\n');
  await git('switch', '-c', 'feature');
  await write('local.cfg', 'from the branch\n');
  await write('cache', 'from the branch\n');
  await git('add', '-f', 'local.cfg', 'cache');
  await git('commit', '-m', 'commit ignored files');
  await git('switch', 'main');
  await write('local.cfg', 'mine\n');
  await mkdir(path.join(root, 'cache'));
  await write('cache/kept', 'mine\n');
  const mine = async (dir = root) => [await readFile(path.join(dir, 'local.cfg'), 'utf8'), await readFile(path.join(dir, 'cache', 'kept'), 'utf8')];
  return { ...repo, mine };
}

const blocking = (result: Awaited<ReturnType<typeof runBranchAction>>) =>
  !result.ok && result.error.type === 'overwrites' ? result.error.files.map((file) => file.replace(/\/$/, '')).sort() : result;

describe('ignored files', () => {
  it('a switch leaves them alone and names them', async () => {
    const { exec, git, mine } = await ignoredHere();

    expect(blocking(await runBranchAction(exec, { kind: 'switch', name: 'feature' }))).toEqual(['cache', 'local.cfg']);
    expect(await git('branch', '--show-current')).toBe('main');
    expect(await mine()).toEqual(['mine\n', 'mine\n']);
  });

  it.each([['fast-forward', false], ['merge commit', true]])('a merge into the folder holding base leaves them alone (%s)', async (_how, moved) => {
    const { git, commit, write, root } = await folder();
    await commit('.gitignore', 'local.cfg\ncache\n');
    const work = path.join(await temp(), 'work');
    await git('worktree', 'add', '-q', '-b', 'feature', work);
    await write('local.cfg', 'from the branch\n', work);
    await write('cache', 'from the branch\n', work);
    await execFileAsync('git', ['add', '-f', 'local.cfg', 'cache'], { cwd: work });
    await execFileAsync('git', ['commit', '-m', 'commit ignored files'], { cwd: work });
    if (moved) await commit('b.txt', 'main moved on\n');
    await write('local.cfg', 'mine\n');
    await mkdir(path.join(root, 'cache'));
    await write('cache/kept', 'mine\n');
    const before = await git('rev-parse', 'main');

    const result = await runBranchAction(createGitExec({ cwd: work }), { kind: 'merge', base: 'main', deleteBranch: true });

    expect(blocking(result)).toEqual(['cache', 'local.cfg']);
    expect(await git('rev-parse', 'main')).toBe(before);
    expect(await readFile(path.join(root, 'local.cfg'), 'utf8')).toBe('mine\n');
    expect(await readFile(path.join(root, 'cache', 'kept'), 'utf8')).toBe('mine\n');
  });

  it('keeps an ignored file that main stopped tracking and the branch still changed', async () => {
    const repo = await folder();
    const { git, write, commit, root } = repo;
    await commit('local.cfg', 'shared\n');
    await git('branch', 'feature');
    await git('rm', '-q', '--cached', 'local.cfg');
    await write('.gitignore', 'local.cfg\n');
    await git('add', '.gitignore');
    await git('commit', '-qm', 'stop tracking it');
    await git('switch', '-q', 'feature');
    await commit('local.cfg', 'from the branch\n');
    // The file is mine only on main, where nothing tracks it.
    await git('switch', '-q', 'main');
    await write('local.cfg', 'mine\n');
    const work = path.join(await temp(), 'work');
    await git('worktree', 'add', '-q', work, 'feature');

    const result = await runBranchAction(createGitExec({ cwd: work }), { kind: 'merge', base: 'main', deleteBranch: true });

    expect(blocking(result)).toEqual(['local.cfg']);
    expect(await readFile(path.join(root, 'local.cfg'), 'utf8')).toBe('mine\n');
  });

  it('keeps an ignored file where a folder rename on main would move what the branch added', async () => {
    const repo = await folder();
    const { git, write, commit, root } = repo;
    await mkdir(path.join(root, 'old'));
    await commit('old/one.txt', 'one\ntwo\nthree\n');
    await git('switch', '-qc', 'feature');
    await commit('old/local.cfg', 'from the branch\n');
    await git('switch', '-q', 'main');
    await git('mv', 'old', 'new');
    await write('.gitignore', 'local.cfg\n');
    await git('add', '-A');
    await git('commit', '-qm', 'rename the folder');
    await write('new/local.cfg', 'mine\n');

    // From a second checkout, so main's folder (with my file) is the one merged into.
    const work = path.join(await temp(), 'work');
    await git('worktree', 'add', '-q', work, 'feature');
    const result = await runBranchAction(createGitExec({ cwd: work }), { kind: 'merge', base: 'main', deleteBranch: true });

    expect(blocking(result)).toEqual(['new/local.cfg']);
    expect(await readFile(path.join(root, 'new', 'local.cfg'), 'utf8')).toBe('mine\n');
  });

  it('keeps an ignored file whose name differs only in case, where the folder does not tell them apart', async () => {
    const repo = await folder();
    const { git, write, commit, root } = repo;
    await git('config', 'core.ignorecase', 'true');
    await commit('.gitignore', 'local.cfg\n');
    await git('switch', '-qc', 'feature');
    await write('Local.cfg', 'from the branch\n');
    await git('add', '-f', 'Local.cfg');
    await git('commit', '-qm', 'same name, other case');
    await git('switch', '-q', 'main');
    await commit('b.txt', 'main moved on\n');
    await write('local.cfg', 'mine\n');
    const work = path.join(await temp(), 'work');
    await git('worktree', 'add', '-q', work, 'feature');

    const result = await runBranchAction(createGitExec({ cwd: work }), { kind: 'merge', base: 'main', deleteBranch: true });

    expect(blocking(result)).toEqual(['local.cfg']);
    expect(await readFile(path.join(root, 'local.cfg'), 'utf8')).toBe('mine\n');
  });

  it('merges a branch that adds a submodule whose folder is already there', async () => {
    const other = await folder();
    const repo = await folder();
    const { exec, git, write } = repo;
    await git('switch', '-qc', 'feature');
    await git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', other.root, 'sub');
    await git('commit', '-qm', 'add a submodule');
    // git leaves the submodule's folder behind on a branch that does not have it.
    await git('switch', '-q', 'main');
    // Not `commit`: its `add -A` would put the folder left behind into main.
    await write('b.txt', 'main moved on\n');
    await git('add', 'b.txt');
    await git('commit', '-qm', 'main moved on');
    await git('switch', '-q', 'feature');

    expect(await runBranchAction(exec, { kind: 'merge', base: 'main', deleteBranch: true })).toMatchObject({ ok: true, value: { switchedTo: 'main' } });
    expect(await git('ls-tree', '--name-only', 'main', 'sub')).toBe('sub');
  });

  it('going back to base leaves alone an ignored file the pulled commits add', async () => {
    const origin = await temp();
    const { exec, git, commit, write, root } = await folder();
    await execFileAsync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
    await commit('.gitignore', 'local.cfg\n');
    await git('remote', 'add', 'origin', origin);
    await git('push', '-q', '-u', 'origin', 'main');
    await git('switch', '-c', 'feature');
    await write('local.cfg', 'from the branch\n');
    await git('add', '-f', 'local.cfg');
    await git('commit', '-m', 'commit an ignored file');
    const head = await git('rev-parse', 'HEAD');
    await git('push', '-q', 'origin', 'feature:main');
    await git('rm', '-q', '--cached', 'local.cfg');
    await git('commit', '-qm', 'untrack it here');
    await write('local.cfg', 'mine\n');

    expect(blocking(await runBranchAction(exec, { kind: 'back', base: 'main', mergedHead: head, deleteBranch: true }))).toEqual(['local.cfg']);
    expect(await git('branch', '--show-current')).toBe('feature');
    expect(await readFile(path.join(root, 'local.cfg'), 'utf8')).toBe('mine\n');
  });

  it('a post-checkout hook that fails does not make a switch that happened count as failed', async () => {
    const { exec, git, write, root } = await diverged();
    await write('.git/hooks/post-checkout', '#!/bin/sh\nexit 1\n');
    await chmod(path.join(root, '.git/hooks/post-checkout'), 0o755);

    expect(await runBranchAction(exec, { kind: 'switch', name: 'main' })).toEqual({ ok: true, value: { switchedTo: 'main', kept: false } });
    expect(await git('branch', '--show-current')).toBe('main');
  });
});

it('says the preview of a merge the person asked for is theirs, and the preview the page shows is not', async () => {
  const { exec } = await diverged();
  const previews: (boolean | undefined)[] = [];
  const watched = Object.assign(Object.create(exec) as typeof exec, {
    exec: (...[args, options]: Parameters<typeof exec.exec>) => {
      if (args.includes('merge-tree')) previews.push(options?.person);
      return exec.exec(args, options);
    },
  });
  await readBranchState(watched, 'main');
  await runBranchAction(watched, { kind: 'merge', base: 'main', deleteBranch: false });
  expect(previews).toEqual([undefined, true]);
});

it('does not work in a folder the list of worktrees names that is not a checkout of this repository', async () => {
  const { exec, git, commit } = await folder();
  const work = path.join(await temp(), 'work');
  await git('switch', '-q', '-c', 'feature');
  await git('worktree', 'add', '-q', work, 'main');
  await commit('b.txt', 'two\n');
  // Another repository where the worktree was, with a change of its own.
  const other = await folder();
  await rm(work, { recursive: true });
  await rename(other.root, work);
  await other.write('a.txt', 'changed\n', work);
  const ran: string[] = [];
  const watched = (at: BoundExec): BoundExec => Object.assign(Object.create(at) as BoundExec, {
    exec: (args: string[], options?: ExecOptions) => { if (at.cwd === work || args.includes(work)) ran.push(args.join(' ')); return at.exec(args, options); },
    withCwd: (cwd: string) => watched(at.withCwd(cwd)),
  });

  expect((await readBranchState(watched(exec), 'main')).elsewhere).toBeNull();
  expect(await runBranchAction(watched(exec), { kind: 'merge', base: 'main', deleteBranch: false }))
    .toEqual({ ok: false, error: { type: 'elsewhere', branch: 'main', path: work } });
  expect([...new Set(ran)]).toEqual(['rev-parse --path-format=absolute --git-common-dir']);
});
