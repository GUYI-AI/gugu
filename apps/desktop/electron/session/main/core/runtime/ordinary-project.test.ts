import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { setGitExecutableOverride } from '@main/core/utils/exec';

/**
 * @@@ordinary-project - in a project no sandboxed session works in, Gugu's git is what it was before there was a sandbox,
 * letter for letter: which commands, in which folder, with which settings. `ordinary-project.txt` was recorded on dev without
 * the sandbox. Record it again (`RECORD=1`) only for a change that is meant for everyone.
 */
const EXPECTED = join(import.meta.dirname, 'ordinary-project.txt');
const mocks = vi.hoisted(() => ({ port: undefined as unknown as import('node:events').EventEmitter & { postMessage: (message: unknown) => void } }));
vi.mock('node:worker_threads', async (original) => ({ ...await original<object>(), get parentPort() { return mocks.port; } }));
vi.mock('@main/core/dependencies/dependency-managers', () => ({ getDependencyManager: async () => ({ probe: async () => undefined }) }));
vi.mock('@gugu/session-core/services/fs-watch/worker', () => ({ spawnFsWatchWorker: () => ({ watch: () => ({ ready: async () => undefined, release: async () => undefined }), dispose: async () => undefined }) }));
vi.mock('@main/worker-manifest', () => ({
  desktopWorkerPath: () => '',
  // The status thread's own program, on this thread.
  startDesktopWorker: () => {
    const ours = Object.assign(new EventEmitter(), { postMessage: (message: unknown) => void mocks.port.emit('message', message), terminate: async () => 0 });
    mocks.port = Object.assign(new EventEmitter(), { postMessage: (message: unknown) => void ours.emit('message', message), close: () => void ours.emit('exit', 0) });
    const started = import('../git/status/worker');
    return Object.assign(ours, { postMessage: (message: unknown) => void started.then(() => mocks.port.emit('message', message)) });
  },
}));

let root: string, project: string, log: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'ordinary-project-')));
  [project, log] = [join(root, 'project'), join(root, 'log')];
  await mkdir(join(root, 'home'));
  await writeFile(join(root, 'home/.gitconfig'), '[user]\n\tname = a\n\temail = a@a\n[protocol "file"]\n\tallow = always\n[init]\n\tdefaultBranch = main\n');
  for (const [name, value] of Object.entries({ HOME: join(root, 'home'), GUGU_HOME: join(root, 'gugu'), GIT_CONFIG_NOSYSTEM: '1' })) vi.stubEnv(name, value);
  git(root, 'init', '-q', '--bare', 'server');
  for (const name of ['lib', 'project']) {
    git(root, 'init', '-q', name);
    await writeFile(join(root, name, 'a.txt'), 'a\n');
    git(join(root, name), 'add', '.');
    git(join(root, name), 'commit', '-qm', 'one');
  }
  git(project, 'submodule', 'add', '-q', join(root, 'lib'), 'sub');
  git(project, 'commit', '-qm', 'sub');
  git(project, 'remote', 'add', 'origin', join(root, 'server'));
  git(project, 'push', '-qu', 'origin', 'main');
  // Everything a repository can have git run: a hook, a file watcher, a diff program.
  for (const name of ['hooks/reference-transaction', 'watch', 'diff']) {
    await mkdir(join(root, 'programs/hooks'), { recursive: true });
    await writeFile(join(root, 'programs', name), `#!/bin/sh\necho ${name} >> '${root}/ran'\nexit ${name === 'watch' ? 1 : 0}\n`, { mode: 0o755 });
  }
  git(project, 'config', 'core.hooksPath', join(root, 'programs/hooks'));
  git(project, 'config', 'core.fsmonitor', join(root, 'programs/watch'));
  const recorder = join(root, 'git');
  await writeFile(recorder, `#!/bin/sh\n{ printf '%s' "$PWD"; for a; do printf ' | %s' "$a"; done; printf ' || %s' "LC_ALL=$LC_ALL LANG=$LANG GIT_TERMINAL_PROMPT=$GIT_TERMINAL_PROMPT GIT_ASKPASS=\${GIT_ASKPASS-unset} SSH_ASKPASS=\${SSH_ASKPASS-unset} GCM_INTERACTIVE=$GCM_INTERACTIVE GIT_OPTIONAL_LOCKS=\${GIT_OPTIONAL_LOCKS-unset}"; } | tr '\\n' ' ' >> '${log}.'$$; mv '${log}.'$$ '${log}-'$$; exec git "$@"\n`);
  await chmod(recorder, 0o755);
  setGitExecutableOverride(recorder);
});
afterAll(async () => { setGitExecutableOverride(null); vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });

it('runs the git it always ran, and what that git runs', async () => {
  const { runtimeManager } = await import('./runtime-manager');
  const lease = await runtimeManager.acquire();
  const [{ value: worktree, release: closeWorktree }, { value: repository, release: closeRepository }] = [await lease.value.git.openWorktree(project), await lease.value.git.openRepository(project)];
  await writeFile(join(project, 'a.txt'), 'b\n');
  await writeFile(join(project, 'new.txt'), 'new\n');
  await writeFile(join(project, 'sub/a.txt'), 'changed in the submodule\n');
  const status = await worktree.getStatus();
  await worktree.getHead();
  await worktree.getLog();
  await worktree.stageAll();
  await worktree.unstageAll();
  await worktree.isFileCleanlyTracked('a.txt');
  await worktree.getFileAtRef('a.txt', 'HEAD');
  await worktree.stage(['a.txt']);
  await worktree.commit('two');
  await worktree.push();
  await worktree.pull();
  await repository.fetch();
  await repository.getRefs();
  await closeWorktree();
  await closeRepository();
  await lease.release();
  const lines = await Promise.all((await readdir(root)).filter((name) => name.startsWith('log-')).map((name) => readFile(join(root, name), 'utf8')));
  const plain = (text: string) => text.replaceAll(root, '<root>').replace(/[0-9a-f]{40}/g, '<commit>').replace(/"(sequence|mtimeMs|updatedAt)":\d+(\.\d+)?/g, '"$1":0');
  const distinct = (all: string[]) => [...new Set(all.map(plain))].sort().join('\n');
  const commands = lines.map((line) => line.split(' || '));
  const ran = existsSync(join(root, 'ran')) ? readFileSync(join(root, 'ran'), 'utf8').trim().split('\n') : [];
  const report = `${distinct(commands.map(([command]) => command!))}\n\nall with\n${distinct(commands.map(([, settings]) => settings!))}\n\nprograms of the project that ran\n${distinct(ran)}\n\nwhat the panel shows\n${plain(JSON.stringify(status))}\n`;
  if (process.env.RECORD) writeFileSync(EXPECTED, report);
  expect(report).toBe(readFileSync(EXPECTED, 'utf8'));
}, 60_000);
