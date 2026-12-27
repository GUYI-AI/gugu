import { execFileSync } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { BoundExec } from '../exec';
import { createGitExec } from './git-env';
import { GitRuntime } from './git-runtime';

it('asks the remote of a folder from that folder, so whoever starts git knows which one it is', async () => {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'git-runtime-')));
  const git = (...args: string[]) => execFileSync('git', ['-C', folder, '-c', 'user.name=a', '-c', 'user.email=a@a', ...args]);
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'one');
  git('checkout', '-q', '--detach');
  git('remote', 'add', 'origin', folder);
  const asked: string[] = [];
  const at = (cwd: string): BoundExec => {
    const real = createGitExec({ cwd });
    return Object.assign(Object.create(real) as BoundExec, { exec: (args: string[]) => { if (args.includes('show')) asked.push(cwd); return real.exec(args); }, withCwd: at });
  };
  const runtime = new GitRuntime({ exec: at(tmpdir()) });
  try {
    expect(await runtime.inspectPath(folder)).toMatchObject({ kind: 'repository', rootPath: folder });
    expect(asked).toEqual([folder]);
  } finally {
    await runtime.dispose();
    await rm(folder, { recursive: true, force: true });
  }
});

it('closes while a worktree is still held: nobody has to give it back first', async () => {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'git-runtime-')));
  const git = (...args: string[]) => execFileSync('git', ['-C', folder, '-c', 'user.name=a', '-c', 'user.email=a@a', ...args]);
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'one');
  const runtime = new GitRuntime({ exec: createGitExec({ cwd: tmpdir() }) });
  try {
    const held = await runtime.openWorktree(folder);
    const unsubscribe = held.value.subscribe(() => undefined);
    await runtime.dispose();
    unsubscribe();
    await held.release();
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

it('does not open a folder a repository names as its top that is not a checkout of it', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'git-runtime-')));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root });
  git('init', '-q', 'mine');
  git('init', '-q', 'other');
  git('-C', 'mine', 'config', 'core.worktree', join(root, 'other'));
  const runtime = new GitRuntime({ exec: createGitExec({ cwd: root }) });
  try {
    await expect(runtime.openWorktree(join(root, 'mine'))).rejects.toThrow('not a checkout of it');
  } finally {
    await runtime.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
