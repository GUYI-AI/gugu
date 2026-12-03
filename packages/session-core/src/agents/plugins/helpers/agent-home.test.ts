import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createAgentHomeProvisioner, managedAgentHomeReady, resolveAgentHome } from './agent-home';
import { importAgentHome } from './agent-home-import';
import type { AgentConfigRoot } from '../capabilities/session-bundle';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

const spec: AgentConfigRoot = {
  envVar: 'TEST_HOME', userPath: '.test', evidence: 'Fixture CLI configuration root.',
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

it('keeps the user root until the import of its existing configuration settles', async () => {
  const { home, provision } = await fixture();
  await mkdir(home.userConfigRoot, { recursive: true });
  await writeFile(join(home.userConfigRoot, 'settings.json'), '{"theme":"dark"}');

  expect(await managedAgentHomeReady(home)).toBe(false);
  expect(await provision()).toBeNull();

  await importAgentHome(home, { groups: new Set(['settings']) });
  expect(await managedAgentHomeReady(home)).toBe(true);
  expect((await provision())?.configRoot).toBe(home.configRoot);
});

it('uses the managed home at once when the user root has nothing to import', async () => {
  const { home, provision } = await fixture();
  expect(await managedAgentHomeReady(home)).toBe(true);
  await mkdir(home.userConfigRoot, { recursive: true });
  await writeFile(join(home.userConfigRoot, '.DS_Store'), '');
  expect(await managedAgentHomeReady(home)).toBe(true);
  expect((await provision())?.configRoot).toBe(home.configRoot);
});
