import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileSystem } from '@gugu/session-core/files';
import { GitRuntime } from '@gugu/session-core/git';
import { expect, it, onTestFinished, vi } from 'vitest';
import type { ProjectSettingsProvider } from '@main/core/projects/settings/provider';
import { DirectoryGit, workspaceGit } from './directory-git';

vi.mock('./fetch-service', () => ({ GitRepositoryFetchService: class { start() {} stop() {} } }));

it.each([
  ['a repository', '.', false, true],
  ['a folder of a repository', 'sub', false, false],
  ['a folder of a repository, an empty .git in it', 'sub', true, false],
  ['a folder in none, an empty .git in it', '../plain', true, false],
])('%s has git: only with a .git git sees', async (_, name, empty, has) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'directory-git-')));
  const repository = join(root, 'repository'), folder = join(repository, name);
  await mkdir(join(repository, 'sub'), { recursive: true });
  await mkdir(join(root, 'plain'));
  execFileSync('git', ['init', '-q', repository]);
  await writeFile(join(repository, 'a.txt'), 'a\n');
  if (empty) await mkdir(join(folder, '.git'));
  const runtime = new GitRuntime();
  const directory = new DirectoryGit(folder, join(folder, '.git'), runtime, new FileSystem(), {} as ProjectSettingsProvider);
  const workspace = workspaceGit(directory, folder, runtime);
  onTestFinished(async () => { await workspace.close(); await directory.close(); await runtime.dispose(); await rm(root, { recursive: true, force: true }); });
  expect(!!(await workspace.read())).toBe(has);
});
