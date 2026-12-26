import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileSystem } from '@gugu/session-core/files';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const at = vi.hoisted(() => ({ workspace: undefined as unknown, settings: {} as Record<string, unknown>, ran: [] as unknown[] }));
vi.mock('@main/core/projects/utils', () => ({ resolveWorkspace: async () => at.workspace }));
vi.mock('@main/core/projects/project-manager', () => ({ projectManager: { getProject: () => ({ settings: { get: async () => at.settings } }) } }));
vi.mock('./lifecycle-script-coordinator', () => ({ runLifecycleScriptWithPolicy: async (asked: { type: string; script: string }) => { at.ran.push([asked.type, asked.script]); return { kind: 'succeeded' }; } }));
const { rememberSandboxedProject } = await import('@main/core/acp/sandboxed-projects');
const { heldScriptsController } = await import('./held-scripts');

let root: string, project: string;
const config = (scripts: object) => writeFile(join(project, '.gugu.json'), JSON.stringify({ scripts }));
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'held-scripts-')));
  for (const name of ['GUGU_HOME', 'HOME']) vi.stubEnv(name, join(root, 'home'));
  vi.stubEnv('GUGU_MACHINE_HOME', '');
  project = join(root, 'project');
  await mkdir(project);
  Object.assign(at, { workspace: { path: project, configPath: join(project, '.gugu.json'), fileSystem: new FileSystem() }, settings: {}, ran: [] });
  await config({ setup: 'sh tools/prep.sh', run: 'pnpm dev', teardown: 'sh tools/clean.sh' });
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });

it('names the scripts that would have run by themselves, only once a sandbox has run in the project', async () => {
  expect(await heldScriptsController.held('p', 'w')).toEqual([]);
  await rememberSandboxedProject(project);
  expect(await heldScriptsController.held('p', 'w')).toEqual(['setup', 'teardown']);
  at.settings = { autoRunRunScriptOnSessionCreation: true, autoRunSetupScriptOnSessionCreation: false };
  expect(await heldScriptsController.held('p', 'w')).toEqual(['run', 'teardown']);
  await config({});
  expect(await heldScriptsController.held('p', 'w')).toEqual([]);
});

it('runs one when the person asks, as the file says then', async () => {
  await config({ setup: 'sh tools/new.sh' });
  expect(await heldScriptsController.run('p', 'w', 'setup')).toBe(true);
  expect(await heldScriptsController.run('p', 'w', 'teardown')).toBe(false);
  expect(at.ran).toEqual([['setup', 'sh tools/new.sh']]);
});
