import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitErrorMessage } from '@gugu/session-core/git';
import { createGitExec } from '@gugu/session-core/git/git-env';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSessionHostCopy } from '@main/core/host-copy';
import { hostCatalog } from '../../../../../shared/host-localization';
import { projectGuard } from './project-guard';
import { rememberSandboxedProject, requireTrustedGit, sandboxedAround } from './sandboxed-projects';

setSessionHostCopy(hostCatalog('zh-CN').sessionHost);
const STATUS = ['status', '--porcelain'];
let root: string, project: string, program: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const ran = () => existsSync(join(root, 'RAN'));
const forget = () => rm(join(root, 'RAN'), { force: true });
/** Git as Gugu runs it (`DynamicGitExec`), or the same without asking first. */
const run = async (cwd: string, args: string[], ask = true) => {
  await forget();
  const plain = createGitExec({ cwd });
  return (ask && !await requireTrustedGit(plain, args) ? plain : createGitExec({ cwd, sandboxed: true })).exec(args);
};
/** A git folder somewhere the agent can write, whose settings name a program. */
const armed = async (at: string, worktree?: string) => {
  git(root, 'init', '-q', '--bare', at);
  git(root, 'config', '-f', join(at, 'config'), 'core.bare', 'false');
  if (worktree) git(root, 'config', '-f', join(at, 'config'), 'core.worktree', worktree);
  git(root, 'config', '-f', join(at, 'config'), 'core.fsmonitor', program);
};

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'sandboxed-projects-')));
  await mkdir(join(root, 'home'));
  await writeFile(join(root, 'home/.gitconfig'), '[user]\n\tname = a\n\temail = a@a\n[protocol "file"]\n\tallow = always\n[init]\n\tdefaultBranch = main\n');
  for (const [name, value] of Object.entries({ HOME: join(root, 'home'), GUGU_HOME: join(root, 'gugu'), GUGU_MACHINE_HOME: '', GIT_CONFIG_NOSYSTEM: '1' })) vi.stubEnv(name, value);
  program = join(root, 'program.sh');
  await writeFile(program, `#!/bin/sh\ntouch '${root}/RAN'\nexit 1\n`, { mode: 0o755 });
  project = join(root, 'project');
  for (const name of ['lib', 'project']) {
    git(root, 'init', '-q', name);
    await writeFile(join(root, name, 'a.txt'), 'a\n');
    git(join(root, name), 'add', '.');
    git(join(root, name), 'commit', '-qm', 'one');
  }
  git(project, 'submodule', 'add', '-q', join(root, 'lib'), 'sub');
  git(project, 'commit', '-qm', 'sub');
  git(project, 'worktree', 'add', '-q', '.worktrees/w', '-b', 'w');
  await mkdir(join(project, 'src'));
  await rememberSandboxedProject(project);
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });

describe('git in a project a sandbox has run in', () => {
  it('runs in the project, a folder of it, its submodules and its worktrees', async () => {
    for (const folder of ['', 'src', 'sub', '.worktrees/w']) await run(join(project, folder), STATUS);
    for (const args of [['add', '-A'], ['commit', '--allow-empty', '-m', 'x'], ['switch', '-c', 'other']]) await run(project, args);
  });

  const n = () => join(project, 'n');
  it.each<[string, () => Promise<string>]>([
    ['a repository of its own', async () => { git(project, 'init', '-q', 'n'); git(n(), 'config', 'core.fsmonitor', program); return n(); }],
    ['a folder laid out as a git folder, with no .git', async () => { await armed(join(project, 'bare'), join(project, 'bare')); return join(project, 'bare'); }],
    ['a .git file that leads to a new folder in .git', async () => {
      await armed(join(project, '.git/fake'), n()); await mkdir(n()); await writeFile(join(n(), '.git'), `gitdir: ${project}/.git/fake`); return n();
    }],
    ['a .git file that leads there through modules/..', async () => {
      await armed(join(project, '.git/fake'), n()); await mkdir(n()); await writeFile(join(n(), '.git'), `gitdir: ${project}/.git/modules/../fake`); return n();
    }],
    ['a .git that is a link', async () => { await armed(join(project, '.git/fake'), n()); await mkdir(n()); await symlink('../.git/fake', join(n(), '.git')); return n(); }],
    ['a git folder that takes its settings from another', async () => {
      await armed(join(project, '.git/fake'), n());
      await mkdir(join(project, '.git/fake2'));
      await cp(join(project, '.git/HEAD'), join(project, '.git/fake2/HEAD'));
      await writeFile(join(project, '.git/fake2/commondir'), join(project, '.git/fake'));
      await mkdir(n()); await writeFile(join(n(), '.git'), `gitdir: ${project}/.git/fake2`); return n();
    }],
    ['a git folder outside the project', async () => { await armed(join(root, 'tmp-of-the-agent'), n()); await mkdir(n()); await writeFile(join(n(), '.git'), `gitdir: ${root}/tmp-of-the-agent`); return n(); }],
    ['a submodule with a git folder of its own', async () => {
      await unlink(join(project, 'sub/.git')); await cp(join(project, '.git/modules/sub'), join(project, 'sub/.git'), { recursive: true });
      git(project, 'config', '-f', 'sub/.git/config', '--unset', 'core.worktree'); git(project, 'config', '-f', 'sub/.git/config', 'core.fsmonitor', program);
      return join(project, 'sub');
    }],
    ['a folder swapped for a link into another repository', async () => {
      git(project, 'init', '-q', 'evil'); git(join(project, 'evil'), 'config', 'core.fsmonitor', program); await mkdir(join(project, 'evil/deep')); await symlink('evil/deep', join(project, 'x'));
      return join(project, 'x');
    }],
  ])('is refused in %s, which would run its program', async (_what, make) => {
    const folder = await make();
    await run(folder, STATUS, false).catch(() => {});
    expect(ran()).toBe(true);
    await expect(run(folder, STATUS)).rejects.toThrow(/咕咕没有运行这条 git 命令.*单独的 git 设置/);
    expect(ran()).toBe(false);
  });

  it.each<[string, (at: string) => Promise<void>]>([
    ['that was no repository, laid out as a git folder', async (at) => armed(at, at)],
    ['whose .git file leads to a folder inside it', async (at) => { git(root, 'init', '-q', `--separate-git-dir=${at}/.bare`, at); git(at, 'config', 'core.fsmonitor', program); }],
  ])('is refused in a project %s', async (_what, make) => {
    const other = join(root, 'other');
    await mkdir(other);
    await rememberSandboxedProject(other);
    await make(other);
    await run(other, STATUS, false).catch(() => {});
    expect(ran()).toBe(true);
    await expect(run(other, STATUS)).rejects.toThrow('不是普通文件夹');
    expect(ran()).toBe(false);
  });

  it('that is a folder of a bigger repository runs there and in its submodules, kept above', async () => {
    const app = join(root, 'big/app');
    git(root, 'init', '-q', 'big');
    await mkdir(app);
    await writeFile(join(app, 'f'), 'f');
    git(join(root, 'big'), 'add', '.');
    git(join(root, 'big'), 'commit', '-qm', 'one');
    git(join(root, 'big'), 'submodule', 'add', '-q', join(root, 'lib'), 'app/lib');
    await rememberSandboxedProject(app);
    for (const folder of [app, join(app, 'lib'), join(root, 'big')]) await run(folder, STATUS);
    await run(join(root, 'big'), ['add', '-A']);
    // What the agent makes a submodule of the bigger one is looked at as well.
    git(app, 'init', '-q', 'n');
    git(join(app, 'n'), 'commit', '-q', '--allow-empty', '-m', 'one');
    git(join(root, 'big'), 'add', 'app/n');
    await expect(run(join(root, 'big'), ['add', '-A'])).rejects.toThrow(`${app}/n 有自己单独的 git 设置`);
  });

  it('is refused for what a person starts while a submodule named in the index has settings of its own', async () => {
    git(project, 'init', '-q', 'n');
    git(n(), 'commit', '-q', '--allow-empty', '-m', 'one');
    git(project, 'add', 'n');
    await writeFile(join(n(), '.gitattributes'), '* filter=z\n');
    git(n(), 'config', 'filter.z.clean', program);
    await run(project, STATUS);
    for (const args of [['add', '-A'], ['commit', '-m', 'x'], ['switch', '-c', 'other'], ['pull']]) {
      await expect(run(project, args)).rejects.toThrow(`${n()} 有自己单独的 git 设置`);
    }
    expect(ran()).toBe(false);
  });

  it('a fetch goes into no submodule, whatever .gitmodules says', async () => {
    git(root, 'clone', '-q', '--recurse-submodules', 'project', 'copy');
    const copy = join(root, 'copy');
    git(join(root, 'lib'), 'commit', '-q', '--allow-empty', '-m', 'two');
    git(join(project, 'sub'), 'pull', '-q', 'origin', 'main');
    git(project, 'commit', '-qam', 'bump');
    git(join(copy, 'sub'), 'config', 'remote.origin.uploadpack', program);
    await forget();
    await createGitExec({ cwd: copy }).exec(['fetch']).catch(() => {});
    expect(ran()).toBe(true);
    await forget();
    await createGitExec({ cwd: copy, sandboxed: true }).exec(['fetch', '--force']);
    expect(ran()).toBe(false);
  });
});

describe('a link in the git folder of such a project', () => {
  const outside = () => join(root, 'home/.bashrc');
  const link = async (name: string) => { await rm(join(project, '.git', name), { force: true }); await symlink(outside(), join(project, '.git', name)); };
  beforeEach(() => writeFile(outside(), 'mine\n'));

  it.each([['FETCH_HEAD', ['fetch', '.']], ['index', ['add', 'a.txt']], ['logs/HEAD', ['commit', '--allow-empty', '-m', 'x']]])('stops a command that would write through %s', async (name, args) => {
    if (name === 'index') await cp(join(project, '.git/index'), outside());
    const before = await readFile(outside());
    await link(name);
    await writeFile(join(project, 'a.txt'), 'changed\n');
    await expect(run(project, args)).rejects.toThrow(new RegExp(`${name} 是指向 ${outside()} 的链接`));
    expect(await readFile(outside())).toEqual(before);
    await run(project, args, false).catch(() => {});
    expect(await readFile(outside())).not.toEqual(before);
  });

  it.each(['hooks', 'info', 'modules', 'worktrees', 'lfs', 'refs', 'logs', 'objects', 'new'])('stops git, or the sandbox keeps its folder read-only: %s', async (name) => {
    await mkdir(join(project, '.git', name), { recursive: true });
    await symlink(outside(), join(project, '.git', name, 'x'));
    const stopped = await run(project, ['add', '-A']).then(() => false, () => true);
    expect(stopped).not.toBe((await projectGuard(project)).includes(join(project, '.git', name)));
  });

  it('that was there before the first sandbox stops nothing, until it leads elsewhere; a later sandbox does not make a new one old', async () => {
    const old = join(root, 'old');
    git(root, 'init', '-q', 'old');
    await rename(join(old, '.git/description'), join(root, 'description'));
    await symlink(join(root, 'description'), join(old, '.git/description'));
    await rememberSandboxedProject(old);
    await run(old, STATUS);
    await unlink(join(old, '.git/description'));
    await symlink(outside(), join(old, '.git/description'));
    await rememberSandboxedProject(old);
    await expect(run(old, STATUS)).rejects.toThrow('description 是指向');
  });
});

it('a read leaves the index as it is, and still tells a touched file from a changed one', async () => {
  const index = () => readFile(join(project, '.git/index'));
  await writeFile(join(project, 'a.txt'), 'a\n');
  const before = await index();
  expect((await run(project, STATUS)).stdout).not.toContain('a.txt');
  expect((await run(project, ['diff', '--numstat'])).stdout).toBe('');
  expect(await index()).toEqual(before);
  await writeFile(join(project, 'a.txt'), 'b\n');
  expect((await run(project, ['diff', '--numstat'])).stdout).toBe('1\t1\ta.txt\n');
});

describe('any other project', () => {
  it('is asked about nothing and has git run as it always did, a repository inside it included', async () => {
    const other = join(root, 'lib');
    git(other, 'init', '-q', 'n');
    const plain = createGitExec({ cwd: join(other, 'n') });
    const exec = vi.spyOn(plain, 'exec');
    expect(await requireTrustedGit(plain, ['add', '-A'])).toBe(false);
    expect(exec).not.toHaveBeenCalled();
    expect(await sandboxedAround(other)).toBeNull();
  });

  it('an ordinary folder in a sandboxed project fails as git always does there, and a broken repository is not run in', async () => {
    const folder = join(root, 'folder');
    await mkdir(folder);
    await rememberSandboxedProject(folder);
    const said = (cwd: string, ask: boolean) => run(cwd, STATUS, ask).then(() => 'ok', gitErrorMessage);
    expect(await said(folder, true)).toMatch(/not a git repository/);
    await writeFile(join(project, '.git/config'), '[broken');
    expect(await said(project, true)).toMatch(/bad config|fatal/);
  });
});

it('the project, what is in it and what it is in have had a sandbox; its neighbours have not', async () => {
  for (const folder of [project, join(project, 'src'), root]) expect(await sandboxedAround(folder)).toBe(project);
  expect(await sandboxedAround(join(root, 'lib'))).toBeNull();
});
