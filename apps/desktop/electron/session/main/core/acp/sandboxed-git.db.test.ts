import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { hostCatalog } from '../../../../../shared/host-localization';
import { setSessionHostCopy } from '@main/core/host-copy';

const mocks = vi.hoisted(() => ({ db: undefined as unknown, boxedGit: vi.fn(async (launcher: string) => launcher) }));
vi.mock('@main/db/client', () => ({ get db() { return mocks.db; } }));
vi.mock('@gugu/session-runtime/box', () => ({ boxedGit: mocks.boxedGit }));
const { gitProgram } = await import('./sandboxed-git');
setSessionHostCopy(hostCatalog('en-US').sessionHost);

let fixture: Awaited<ReturnType<typeof openFixture>>, root: string, project: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=a', '-c', 'user.email=a@a', ...args], { encoding: 'utf8', stdio: 'pipe' });
const repository = async (path: string) => { await mkdir(path, { recursive: true }); git(path, 'init', '-q', '-b', 'main'); git(path, 'commit', '-q', '--allow-empty', '-m', 'one'); };
const sandboxed = (path: string) => fixture.sqlite.exec(`INSERT INTO workspaces (id, type, kind, location, path) VALUES ('${path}', 'local', 'worktree', 'local', '${path}');
  INSERT INTO sessions (id, project_id, provider, runtime, workspace_id, config) VALUES ('in ${path}', 'p', 'claude', 'acp', '${path}', '{"version":"1","type":"acp","sandbox":true}')`);
/** What the box that reads this folder may write, and read besides that. */
const box = async (folder: string) => { mocks.boxedGit.mockClear(); await gitProgram(folder); return (mocks.boxedGit.mock.calls[0] as unknown[] | undefined)?.[2] as { write: string[]; read: string[] } | undefined; };

beforeEach(async () => {
  mocks.boxedGit.mockClear();
  fixture = await openFixture('empty');
  mocks.db = fixture.db;
  root = await realpath(await mkdtemp(join(tmpdir(), 'sandboxed-git-')));
  vi.stubEnv('GUGU_HOME', join(root, 'gugu'));
  project = join(root, 'project');
  fixture.sqlite.exec(`INSERT INTO projects (id, name, path) VALUES ('p', 'P', '${project}')`);
});
afterEach(async () => { fixture.close(); vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });

it('is the person\'s own git where no sandboxed session works', async () => {
  await repository(project);
  sandboxed(join(root, 'project-2'));
  expect(await box(project)).toBeUndefined();
  expect(await gitProgram(project)).not.toContain('sandbox-homes');
});

it('writes the session\'s folder and reads nothing else, whatever the project\'s own .git says', async () => {
  await repository(project);
  sandboxed(project);
  git(project, 'config', 'core.worktree', root);
  expect(await box(project)).toMatchObject({ write: [project], read: [] });
  await mkdir(join(project, 'src'));
  await gitProgram(join(project, 'src'));
  expect(mocks.boxedGit).toHaveBeenCalledOnce();
});

it.each([
  ['a file that names another repository', async (other: string) => writeFile(join(project, '.git'), `gitdir: ${other}/.git\n`)],
  ['a file that names another repository\'s worktree', async (other: string) => { git(other, 'worktree', 'add', '-q', join(root, 'theirs')); await writeFile(join(project, '.git'), `gitdir: ${other}/.git/worktrees/theirs\n`); }],
  ['a submodule\'s', async (other: string) => { const own = join(other, '.git/modules/project'); await mkdir(own, { recursive: true }); await writeFile(join(project, '.git'), `gitdir: ${own}\n`); }],
  ['a link to another repository', async (other: string) => symlink(join(other, '.git'), join(project, '.git'))],
])('is not read at all when its .git is %s', async (_what, plant) => {
  await mkdir(project);
  await repository(join(root, 'other'));
  sandboxed(project);
  await plant(join(root, 'other'));
  await expect(gitProgram(project)).rejects.toThrow(`Use git in a terminal to see them: ${project}`);
  expect(mocks.boxedGit).not.toHaveBeenCalled();
});

it('reads the repository of a linked worktree, which names it back, and the one around a folder', async () => {
  const main = join(root, 'main'), tree = join(root, 'tree');
  await repository(main);
  git(main, 'worktree', 'add', '-q', tree);
  sandboxed(tree);
  expect((await readFile(join(tree, '.git'), 'utf8')).trim()).toBe(`gitdir: ${main}/.git/worktrees/tree`);
  expect(await box(tree)).toMatchObject({ write: [tree], read: [join(main, '.git')] });
  await mkdir(join(main, 'packages/web'), { recursive: true });
  sandboxed(join(main, 'packages/web'));
  expect(await box(join(main, 'packages/web'))).toMatchObject({ write: [join(main, 'packages/web')], read: [main] });
  expect(await box(main)).toMatchObject({ write: [], read: [main] });
});
