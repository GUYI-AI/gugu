import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createAgentHomeProvisioner, harnessOsHome, nativeHomeRoots, resolveAgentHome } from './agent-home';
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

it('finds a profile harness\'s default root in the Windows profile folder, not USERPROFILE', () => {
  const profile = () => 'C:\\Users\\person';
  expect(harnessOsHome({ osHome: 'profile' }, 'D:\\moved', 'win32', profile)).toBe('C:\\Users\\person');
  expect(harnessOsHome({ osHome: 'profile' }, '/home/person', 'linux', profile)).toBe('/home/person');
  expect(harnessOsHome({}, 'D:\\moved', 'win32', profile)).toBe('D:\\moved');
});

it('takes the profile rule in both readers of a harness\'s own root on Windows, and an exported variable still wins', () => {
  const codexLike = { ...spec, osHome: 'profile' as const };
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try {
    const osHomeDir = 'D:\\moved-userprofile';
    const profile = join(userInfo().homedir, '.test');
    expect(profile.startsWith(osHomeDir)).toBe(false);
    expect(nativeHomeRoots(codexLike, {}, osHomeDir)).toEqual([profile]);
    const home = resolveAgentHome({ providerId: 'fixture', injectionMode: 'managed-config-root', configRoot: codexLike,
      guguHome: join(tmpdir(), 'gugu'), osHomeDir, sourceEnv: {} })!;
    expect([home.userConfigRoot, home.legacyUserConfigRoot]).toEqual([profile, join(osHomeDir, '.test')]);
    expect(nativeHomeRoots(codexLike, { TEST_HOME: '/moved' }, osHomeDir)[0]).toBe('/moved');
    // A harness that does not declare the rule keeps USERPROFILE.
    expect(nativeHomeRoots(spec, {}, osHomeDir)).toEqual([join(osHomeDir, '.test')]);
  } finally {
    Object.defineProperty(process, 'platform', platform);
  }
});

it('puts Claude alone in the root of a Gugu account that signs in to its own', () => {
  const at = (providerId: string) => resolveAgentHome({ providerId, injectionMode: 'managed-config-root', configRoot: spec,
    guguHome: '/machine', osHomeDir: '/user', sourceEnv: { GUGU_CLAUDE_HOME: '/account' } })!;
  expect(at('claude').configRoot).toBe(join('/account', 'agent-homes', 'claude', '.test'));
  expect(at('codex').configRoot).toBe(join('/machine', 'agent-homes', 'codex', '.test'));
  expect(at('claude').sharedProjects).toBe(join('/machine', 'agent-homes', 'claude', '.test', 'projects'));
  expect(at('codex').sharedProjects).toBeUndefined();
});
