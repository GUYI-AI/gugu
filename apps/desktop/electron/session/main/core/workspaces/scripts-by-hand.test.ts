import { access, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path, { join } from 'node:path';
import { canonicalPath, FilesRuntime } from '@gugu/session-core/files';
import { LocalExecutionContext } from '@main/core/execution-context/local-execution-context';
import { LocalTerminalProvider } from '@main/core/terminals/impl/local-terminal-provider';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Pty } from '../pty/pty';

vi.mock('@main/core/search/workspace-file-index-service', () => ({ workspaceFileIndexService: { onWorkspaceActivated: vi.fn(), onWorkspaceDeactivated: vi.fn() } }));
vi.mock('@main/db/client', () => ({ db: {} }));
vi.mock('../projects/settings/resolve-tmux-enabled', () => ({ resolveTmuxEnabled: async () => false }));
// The shell line each terminal was started with, run as the terminal would; what a script types into it is run too.
const started = vi.hoisted(() => [] as { args: string[] }[]);
vi.mock('@main/core/pty/local-pty', async () => {
  const { spawn } = await import('node:child_process');
  return { spawnLocalPty: (asked: { command: string; args: string[]; cwd: string; env: Record<string, string> }): Pty => {
    started.push(asked);
    const child = spawn(asked.command, asked.args, { cwd: asked.cwd, env: asked.env, stdio: ['pipe', 'pipe', 'ignore'] });
    return {
      isWritable: () => child.exitCode === null && !child.killed,
      write: (data) => { child.stdin.write(data.replaceAll('\r', '\n')); },
      resize: () => {},
      kill: () => { child.kill('SIGKILL'); },
      onData: (heard) => { child.stdout.on('data', (data: Buffer) => heard(data.toString())); },
      onExit: (heard) => { child.on('exit', (code) => heard({ exitCode: code ?? undefined })); },
    };
  } };
});
const { createWorkspaceFactory } = await import('./workspace-factory');
const { rememberSandboxedProject } = await import('../acp/sandboxed-projects');

let root: string, project: string;
const ran = (name: string) => access(join(root, name)).then(() => true, () => false);
beforeEach(async () => {
  started.length = 0;
  root = await realpath(await mkdtemp(join(tmpdir(), 'scripts-by-hand-')));
  for (const name of ['GUGU_HOME', 'HOME']) vi.stubEnv(name, join(root, 'home'));
  vi.stubEnv('GUGU_MACHINE_HOME', '');
  project = join(root, 'project');
  await mkdir(project);
  const scripts = Object.fromEntries(['setup', 'run', 'teardown'].map((type) => [type, `touch ${join(root, type)}`]));
  await writeFile(join(project, '.gugu.json'), JSON.stringify({ scripts, shellSetup: `touch ${join(root, 'shellSetup')}` }));
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });

/** Opens the project's workspace as a session does, then closes it as quitting Gugu does. */
async function openAndQuit(whileOpen: () => Promise<void>) {
  const files = Object.assign(new FilesRuntime({}), { path });
  const { workspace, onCreateSideEffect, onDestroy } = await createWorkspaceFactory('w', {
    session: { id: 's', title: 'Session' }, projectId: 'p', projectPath: project, workDir: canonicalPath(project), logPrefix: 'test',
    workspaceRuntime: { manager: { acquire: async () => ({ value: { files }, release: async () => {} }) } },
    settings: { get: async () => ({ autoRunRunScriptOnSessionCreation: true }), getDefaultBranch: async () => 'main' },
  } as unknown as import('./workspace-factory').WorkspaceFactoryContext)();
  await onCreateSideEffect!(workspace);
  await whileOpen();
  await onDestroy!(workspace);
  await workspace.lifecycleService.dispose();
  await workspace.dispose();
}

it('a project no sandbox has run in runs its scripts by itself, as it always did', async () => {
  await openAndQuit(() => vi.waitFor(async () => expect([await ran('setup'), await ran('run')]).toEqual([true, true]), { timeout: 10_000 }));
  expect([await ran('teardown'), await ran('shellSetup')]).toEqual([true, true]);
});

it('one a sandbox has run in runs none, neither when it is opened nor on quit', async () => {
  await rememberSandboxedProject(project);
  await openAndQuit(() => new Promise((resolve) => { setTimeout(resolve, 500); }));
  expect(await Promise.all(['setup', 'run', 'teardown', 'shellSetup'].map(ran))).toEqual([false, false, false, false]);
  expect(started).toEqual([]);
});

it.each([
  [false, false, true], [false, true, true], [true, false, true], [true, true, false],
])('a terminal (sandbox has run here: %s, opened again by Gugu: %s) runs the project\'s shellSetup: %s', async (sandboxed, restored, runs) => {
  if (sandboxed) await rememberSandboxedProject(project);
  const terminals = new LocalTerminalProvider({ projectId: 'p', scopeId: 's', sessionPath: project, shellSetup: 'prepare-shell', ctx: new LocalExecutionContext() });
  await terminals.spawnTerminal({ id: `t-${sandboxed}-${restored}`, projectId: 'p', sessionId: 's', name: 'Terminal', shellId: 'system' } as never, undefined, { restored });
  expect(started).toHaveLength(1);
  expect(started[0]!.args.join(' ').includes('prepare-shell')).toBe(runs);
  await terminals.destroyAll();
});
