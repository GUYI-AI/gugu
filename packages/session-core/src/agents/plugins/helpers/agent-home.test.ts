import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createAgentHomeProvisioner, ensureAgentHome, resolveAgentHome } from './agent-home';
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

it('uses the managed home at once, whether or not the user root has configuration to import', async () => {
  const { home, provision } = await fixture();
  await mkdir(home.userConfigRoot, { recursive: true });
  await writeFile(join(home.userConfigRoot, 'settings.json'), '{"theme":"dark"}');

  // Gugu never runs a harness in the person's own root: the import only decides what is copied in.
  expect((await provision())?.configRoot).toBe(home.configRoot);
  await importAgentHome(home, { groups: new Set(['settings']) });
  expect((await provision())?.configRoot).toBe(home.configRoot);
});

it('resolves extra variables into the managed home or the person\'s home, and marks the ones only a sign-in brings', () => {
  const home = resolveAgentHome({
    providerId: 'fixture', injectionMode: 'managed-config-root',
    configRoot: { ...spec, extraEnv: [
      { name: 'FIXTURE_DATA', value: { managed: '.local/share' }, evidence: 'Fixture data root.' },
      { name: 'FIXTURE_PROGRAM', value: { personHome: '.local/share/fixture' }, evidence: 'Fixture program the vendor installed.' },
      { name: 'FIXTURE_TOKENS', value: { personRoot: 'data/tokens.json', whenSignIn: true }, evidence: 'Fixture token file.' },
    ] },
    guguHome: '/gugu', osHomeDir: '/person', sourceEnv: {},
  })!;
  expect(home.extraEnv).toEqual([
    { name: 'FIXTURE_DATA', path: join(home.shadowHome, '.local/share'), whenSignIn: false },
    { name: 'FIXTURE_PROGRAM', path: join('/person', '.local/share/fixture'), whenSignIn: false },
    { name: 'FIXTURE_TOKENS', path: join('/person', '.test', 'data/tokens.json'), whenSignIn: true },
  ]);
});

it('gives an XDG-style variable the parent of the managed root, and finds a moved person root under it', () => {
  const xdg: AgentConfigRoot = { ...spec, envVar: 'XDG_DATA_HOME', userPath: '.local/share/fixture', envAppends: 'fixture' };
  const home = resolveAgentHome({ providerId: 'fixture', injectionMode: 'managed-config-root', configRoot: xdg,
    guguHome: '/gugu', osHomeDir: '/person', sourceEnv: { XDG_DATA_HOME: '/person/data' } })!;
  expect(home.configRoot).toBe(join(home.shadowHome, '.local/share/fixture'));
  expect(home.envValue).toBe(join(home.shadowHome, '.local/share'));
  expect(home.userConfigRoot).toBe(join('/person/data', 'fixture'));
});

it('links the person\'s git configuration into a moved XDG_CONFIG_HOME, and leaves a harness\'s own directory alone', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-home-git-'));
  roots.push(root);
  const xdg: AgentConfigRoot = { ...spec, envVar: 'XDG_CONFIG_HOME', userPath: '.config/fixture', envAppends: 'fixture' };
  const home = resolveAgentHome({ providerId: 'fixture', injectionMode: 'managed-config-root', configRoot: xdg,
    guguHome: join(root, 'gugu'), osHomeDir: join(root, 'user'), sourceEnv: {} })!;
  await mkdir(join(root, 'user', '.config', 'git'), { recursive: true });
  await writeFile(join(root, 'user', '.config', 'git', 'config'), '[user]\n\tname = Person\n');
  await ensureAgentHome(home);
  await ensureAgentHome(home);
  expect(await readFile(join(home.envValue!, 'git', 'config'), 'utf8')).toBe('[user]\n\tname = Person\n');
});

it('gives a swapped home links to the person\'s ssh and git configuration, and keeps what the harness made itself', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-home-swap-'));
  roots.push(root);
  const swap: AgentConfigRoot = { ...spec, envVar: 'GUGU_FIXTURE_HOME', userPath: '.fixture', envAppends: '.fixture', homeSwap: { evidence: 'Fixture reads HOME only.' } };
  const home = resolveAgentHome({ providerId: 'fixture', injectionMode: 'managed-config-root', configRoot: swap,
    guguHome: join(root, 'gugu'), osHomeDir: join(root, 'user'), sourceEnv: {} })!;
  await mkdir(join(root, 'user', '.ssh'), { recursive: true });
  await writeFile(join(root, 'user', '.ssh', 'config'), 'Host example\n');
  await writeFile(join(root, 'user', '.gitconfig'), '[user]\n\tname = Person\n');
  await mkdir(join(home.shadowHome, '.config', 'git'), { recursive: true });
  await writeFile(join(home.shadowHome, '.config', 'git', 'config'), 'harness own\n');
  await ensureAgentHome(home);
  expect(home.envValue).toBe(home.shadowHome);
  expect(await readFile(join(home.shadowHome, '.ssh', 'config'), 'utf8')).toBe('Host example\n');
  expect(await readFile(join(home.shadowHome, '.gitconfig'), 'utf8')).toBe('[user]\n\tname = Person\n');
  expect(await readFile(join(home.shadowHome, '.config', 'git', 'config'), 'utf8')).toBe('harness own\n');
  // No keychains in this home (not macOS): nothing is linked for them.
  await expect(readFile(join(home.shadowHome, 'Library', 'Keychains', 'x'))).rejects.toThrow();
  // macOS: `security` finds keychains through HOME, so the shadow home links the person's.
  await mkdir(join(root, 'user', 'Library', 'Keychains'), { recursive: true });
  await writeFile(join(root, 'user', 'Library', 'Keychains', 'login.keychain-db'), 'keychain');
  await ensureAgentHome(home);
  expect(await readFile(join(home.shadowHome, 'Library', 'Keychains', 'login.keychain-db'), 'utf8')).toBe('keychain');
});
