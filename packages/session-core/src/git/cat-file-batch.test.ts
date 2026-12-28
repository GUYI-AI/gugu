import { execFileSync } from 'node:child_process';
import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import type { BoundExec } from '../exec';
import { CatFileBatch } from './cat-file-batch';
import { createGitExec } from './git-env';

it.skipIf(process.platform === 'win32')('runs the git it is given for this read, and leaves the last one when that changes', async () => {
  const folder = await realpath(await mkdtemp(path.join(tmpdir(), 'cat-file-')));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', ['-C', folder, '-c', 'user.name=a', '-c', 'user.email=a@a', ...args]);
  git('init', '-q');
  await writeFile(path.join(folder, 'a.txt'), 'one\n');
  git('add', 'a.txt');
  git('commit', '-q', '-m', 'one');
  const started = path.join(folder, 'started');
  const stand = async (name: string) => {
    const file = path.join(folder, name);
    await writeFile(file, `#!/bin/sh\necho ${name} >> '${started}'\nexec git "$@"\n`);
    await chmod(file, 0o755);
    return file;
  };
  let program = await stand('first');
  const exec = Object.assign(Object.create(createGitExec({ cwd: folder })) as BoundExec, { program: async () => program });
  const batch = new CatFileBatch({ exec });
  onTestFinished(() => batch.dispose());

  expect(await batch.readText('HEAD:a.txt')).toBe('one\n');
  expect(await batch.readText('HEAD:a.txt')).toBe('one\n');
  program = await stand('second');
  expect(await batch.readText('HEAD:a.txt')).toBe('one\n');
  expect(await readFile(started, 'utf8')).toBe('first\nsecond\n');
});
