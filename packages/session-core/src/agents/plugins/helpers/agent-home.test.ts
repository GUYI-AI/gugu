import { lstat, mkdir, mkdtemp, readlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createAgentHomeProvisioner, linkPersonHome, resolveAgentHome } from './agent-home';
import { importAgentHome } from './agent-home-import';
import type { AgentConfigRoot } from '../capabilities/session-bundle';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

const spec: AgentConfigRoot = {
  env: { TEST_HOME: '.test' }, userPath: '.test', evidence: 'Fixture CLI configuration root.',
  carryExclusions: [], credentialPaths: [],
  importGroups: [{ id: 'settings', paths: ['settings.json'], evidence: 'Fixture settings.' }],
};

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'agent-home-ready-'));
  roots.push(root);
  const guguHome = join(root, 'gugu'), osHomeDir = join(root, 'user');
  const home = resolveAgentHome({ providerId: 'fixture', injectionMode: 'managed-config-root', configRoot: spec,
    guguHome, osHomeDir, sourceEnv: {} })!;
  const provisioner = createAgentHomeProvisioner(guguHome, osHomeDir, {})!;
  return { home, provision: () => provisioner.provision('fixture', 'managed-config-root', spec) };
}

it('uses the managed home at once, whether or not the user root has configuration to import', async () => {
  const { home, provision } = await fixture();
  await mkdir(home.userConfigRoot, { recursive: true });
  await writeFile(join(home.userConfigRoot, 'settings.json'), '{"theme":"dark"}');

  // Gugu never runs a harness in the person's own root: the import only decides what is copied in.
  expect((await provision())?.configRoot).toBe(home.configRoot);
  await importAgentHome(home, { groups: new Set(['settings']) });
  expect((await provision())?.configRoot).toBe(home.configRoot);
});

it('links the person\'s git and ssh into a swapped HOME, and leaves a Windows home alone (no swap there)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-home-links-'));
  roots.push(root);
  const person = join(root, 'person');
  await mkdir(join(person, '.ssh'), { recursive: true });
  await writeFile(join(person, '.gitconfig'), '[user]\n');
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  try {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    await linkPersonHome(join(root, 'windows'), { HOME: join(root, 'windows') }, person);
    await expect(lstat(join(root, 'windows', '.gitconfig'))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    Object.defineProperty(process, 'platform', platform);
  }
  await linkPersonHome(join(root, 'shadow'), { HOME: join(root, 'shadow') }, person);
  expect(await readlink(join(root, 'shadow', '.gitconfig'))).toBe(join(person, '.gitconfig'));
  expect(await readlink(join(root, 'shadow', '.ssh'))).toBe(join(person, '.ssh'));
});
