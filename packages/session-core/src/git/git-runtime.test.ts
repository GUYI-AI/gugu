import { execFileSync } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'vitest';
import { createGitExec } from './git-env';
import { GitRuntime } from './git-runtime';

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
