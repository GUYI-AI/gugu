import { createHash } from 'node:crypto';
import { access, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as toml from 'smol-toml';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PLUGIN_CAPABILITIES, type ResolvedAgentHome } from '@gugu/session-core/agents/plugins';
import { diffAgentHome, importAgentHome, readAgentHomeMarker, reimportAgentHome, resolveAgentHome, scanAgentHome } from '@gugu/session-core/agents/plugins/helpers';
import { antigravitySessionBundleDescriptor } from './antigravity/session-bundle';
import { claudeSessionBundleDescriptor } from './claude/session-bundle';
import { codexSessionBundleDescriptor } from './codex/session-bundle';
import { kimiSessionBundleDescriptor } from './kimi/session-bundle';
import { qwenSessionBundleDescriptor } from './qwen/session-bundle';

// The expectations include the person's settings being copied, which the China build leaves out.
vi.mock('@gugu/core/shared/region', () => ({ CN_BUILD: false }));

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

const descriptors = {
  claude: claudeSessionBundleDescriptor, codex: codexSessionBundleDescriptor, kimi: kimiSessionBundleDescriptor,
  qwen: qwenSessionBundleDescriptor, antigravity: antigravitySessionBundleDescriptor,
};
async function agentHome(providerId: keyof typeof descriptors): Promise<ResolvedAgentHome> {
  const root = await mkdtemp(join(tmpdir(), 'agent-home-plugins-'));
  roots.push(root);
  const descriptor = descriptors[providerId];
  return resolveAgentHome({ providerId, injectionMode: descriptor.injectionMode, configRoot: descriptor.configRoot,
    guguHome: join(root, 'gugu'), osHomeDir: join(root, 'user'), sourceEnv: {} })!;
}
async function put(root: string, path: string, content: unknown) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), typeof content === 'string' ? content : JSON.stringify(content));
}
const text = (root: string, path: string) => readFile(join(root, path), 'utf8');
const json = async (root: string, path: string) => JSON.parse(await text(root, path));
const exists = (root: string, path: string) => access(join(root, path)).then(() => true, () => false);

/** What automatic sync and Refresh do: take what was added or changed only in the terminal. */
async function follow(home: ResolvedAgentHome) {
  const entries = (await diffAgentHome(home)).entries.filter(({ state }) => state === 'userAdded' || state === 'userChanged');
  await reimportAgentHome(home, new Set(entries.map(({ id }) => id)), new Map(entries.map(({ id, revision }) => [id, revision])));
}
const pluginStates = async (home: ResolvedAgentHome) => Object.fromEntries((await diffAgentHome(home)).entries
  .filter(({ group }) => group === 'plugins').map(({ path, state }) => [path, state]));
const everything = { groups: new Set(['settings', 'plugins'] as const) };

/** One Claude plugin as `claude plugin install` leaves it: enablement, record, files. */
async function claudePlugins(root: string, plugins: Record<string, string>) {
  const installed: Record<string, unknown> = {}, enabled: Record<string, boolean> = {};
  for (const [name, version] of Object.entries(plugins)) {
    const [plugin, market] = name.split('@') as [string, string];
    const directory = `plugins/cache/${market}/${plugin}/${version}`;
    installed[name] = [{ scope: 'user', installPath: join(root, directory), version }];
    enabled[name] = true;
    await put(root, `${directory}/skills/use/SKILL.md`, `${name} ${version}`);
  }
  await put(root, 'settings.json', { theme: 'dark', enabledPlugins: enabled });
  await put(root, 'plugins/installed_plugins.json', { version: 2, plugins: installed });
}

describe('plugins are one import item each', () => {
  it('brings a Claude plugin as record, files and enablement, pointing into Gugu', async () => {
    const home = await agentHome('claude'), user = home.userConfigRoot;
    await claudePlugins(user, { 'tool@market': '1.0.0' });
    const outside = join(dirname(user), 'my-marketplace');
    await put(user, 'plugins/known_marketplaces.json', {
      market: { source: { source: 'github', repo: 'example/market' }, installLocation: join(user, 'plugins/marketplaces/market') },
      mine: { source: { source: 'directory', path: outside }, installLocation: outside },
    });
    await put(user, 'plugins/marketplaces/market/.claude-plugin/marketplace.json', { name: 'market' });
    const left = ['plugins/cache/market/tool/1.0.0/.in_use/12', 'plugins/store/state.json', 'plugins/.last_inuse_sweep',
      'plugins/data/tool-market/state.json', 'plugins/cache/market/unrecorded/1.0.0/SKILL.md'];
    for (const path of left) await put(user, path, '{}');

    const { marker, issues } = await importAgentHome(home, everything);

    expect(issues).toEqual([]);
    expect(Object.keys(marker.files).sort()).toEqual(['#{"plugin":"market"}', '#{"plugin":"mine"}', '#{"plugin":"tool@market"}', expect.stringContaining('settings.json#')]);
    const managed = home.configRoot;
    expect(await json(managed, 'settings.json')).toEqual({ theme: 'dark', enabledPlugins: { 'tool@market': true } });
    expect((await json(managed, 'plugins/installed_plugins.json'))).toEqual({ version: 2, plugins: {
      'tool@market': [{ scope: 'user', installPath: join(managed, 'plugins/cache/market/tool/1.0.0'), version: '1.0.0' }] } });
    const markets = await json(managed, 'plugins/known_marketplaces.json');
    expect(markets.market.installLocation).toBe(join(managed, 'plugins/marketplaces/market'));
    expect(markets.mine).toEqual({ source: { source: 'directory', path: outside }, installLocation: outside });
    expect(await text(managed, 'plugins/cache/market/tool/1.0.0/skills/use/SKILL.md')).toBe('tool@market 1.0.0');
    expect(await exists(managed, 'plugins/marketplaces/market/.claude-plugin/marketplace.json')).toBe(true);
    for (const path of left) expect(await exists(managed, path), path).toBe(false);
    // Claude marks the versions its sessions use; that is not a change to the plugin.
    await put(managed, 'plugins/cache/market/tool/1.0.0/.in_use/99', '{}');
    expect(await pluginStates(home)).toEqual({ market: 'unchanged', mine: 'unchanged', 'tool@market': 'unchanged' });
  });

  it('registers the terminal plugins beside the ones Gugu already has', async () => {
    const home = await agentHome('claude');
    await claudePlugins(home.configRoot, { 'own@gugu': '1.0.0' });
    await claudePlugins(home.userConfigRoot, { 'tool@market': '1.0.0' });
    const both = async () => {
      expect(Object.keys((await json(home.configRoot, 'plugins/installed_plugins.json')).plugins).sort()).toEqual(['own@gugu', 'tool@market']);
      expect((await json(home.configRoot, 'settings.json')).enabledPlugins).toEqual({ 'own@gugu': true, 'tool@market': true });
      expect(await exists(home.configRoot, 'plugins/cache/gugu/own/1.0.0/skills/use/SKILL.md')).toBe(true);
    };
    await importAgentHome(home, everything);
    await both();
    await claudePlugins(home.userConfigRoot, { 'tool@market': '2.0.0' });
    await follow(home);
    await both();
  });

  it.each(['claude', 'codex'] as const)('follows a terminal upgrade by replacing the whole %s plugin', async (providerId) => {
    const home = await agentHome(providerId), user = home.userConfigRoot;
    const install = async (version: string) => {
      if (providerId === 'claude') {
        // Claude keeps the version it replaced, marked, for the sessions still using it.
        if (version === '0a000000') await put(user, 'plugins/cache/market/tool/f0000000/.orphaned_at', '1');
        return claudePlugins(user, { 'tool@market': version });
      }
      await rm(join(user, 'plugins/cache/market/tool'), { recursive: true, force: true });
      await put(user, 'config.toml', 'model = "m"\n[plugins."tool@market"]\nenabled = true\n');
      await put(user, `plugins/cache/market/tool/${version}/skills/use/SKILL.md`, version);
    };
    await install('f0000000');
    await importAgentHome(home, everything);
    await install('0a000000');
    expect(await pluginStates(home)).toEqual({ 'tool@market': 'userChanged' });
    await follow(home);
    expect(await exists(home.configRoot, 'plugins/cache/market/tool/0a000000/skills/use/SKILL.md')).toBe(true);
    expect(await exists(home.configRoot, 'plugins/cache/market/tool/f0000000')).toBe(false);
    expect(await pluginStates(home)).toEqual({ 'tool@market': 'unchanged' });
  });

  it('keeps a plugin Gugu holds differently, whole and unrecorded, and asks', async () => {
    const home = await agentHome('codex');
    await put(home.configRoot, 'config.toml', '[plugins."tool@market"]\nenabled = false\n');
    await put(home.configRoot, 'plugins/cache/market/tool/9.0.0/plugin.json', 'gugu');
    await put(home.userConfigRoot, 'config.toml', '[plugins."tool@market"]\nenabled = true\n[marketplaces.market]\nsource = "x"\n');
    await put(home.userConfigRoot, 'plugins/cache/market/tool/1.0.0/plugin.json', 'terminal');

    const { marker, issues } = await importAgentHome(home, everything);

    expect(issues).toEqual([{ path: 'tool@market', reason: 'kept' }]);
    expect(marker.files).not.toHaveProperty(['#{"plugin":"tool@market"}']);
    expect(await exists(home.configRoot, 'plugins/cache/market/tool/1.0.0')).toBe(false);
    expect(toml.parse(await text(home.configRoot, 'config.toml'))).toEqual({
      plugins: { 'tool@market': { enabled: false } }, marketplaces: { market: { source: 'x' } } });
    expect((await pluginStates(home))['tool@market']).toBe('bothChanged');
    const entry = (await diffAgentHome(home)).entries.find(({ path }) => path === 'tool@market')!;
    await reimportAgentHome(home, new Set([entry.id]), new Map([[entry.id, entry.revision]]));
    expect(await exists(home.configRoot, 'plugins/cache/market/tool/9.0.0')).toBe(false);
    expect(await text(home.configRoot, 'plugins/cache/market/tool/1.0.0/plugin.json')).toBe('terminal');
  });

  it('switches off a plugin uninstalled in the terminal, and leaves Gugu its files', async () => {
    const home = await agentHome('claude');
    await claudePlugins(home.userConfigRoot, { 'tool@market': '1.0.0' });
    await importAgentHome(home, everything);
    await claudePlugins(home.userConfigRoot, {});
    expect(await pluginStates(home)).toEqual({ 'tool@market': 'userChanged' });
    await follow(home);
    expect((await json(home.configRoot, 'settings.json')).enabledPlugins).toEqual({});
    expect((await json(home.configRoot, 'plugins/installed_plugins.json')).plugins).toEqual({});
    expect(await exists(home.configRoot, 'plugins/cache/market/tool/1.0.0/skills/use/SKILL.md')).toBe(true);
    expect(await pluginStates(home)).toEqual({});
    // Installed there again, it follows as a new one does.
    await claudePlugins(home.userConfigRoot, { 'tool@market': '1.0.0' });
    await follow(home);
    expect((await json(home.configRoot, 'settings.json')).enabledPlugins).toEqual({ 'tool@market': true });
  });

  // An import made before plugins were items: the settings came with their enablement, the plugin itself did not.
  it('completes a plugin whose enablement an earlier import brought', async () => {
    const home = await agentHome('claude');
    await claudePlugins(home.userConfigRoot, { 'tool@market': '1.0.0' });
    await put(home.configRoot, 'settings.json', await text(home.userConfigRoot, 'settings.json'));
    const { marker } = await importAgentHome(home, { groups: new Set(['settings']) });
    // The record as that import wrote it: settings without their hooks, enablement included.
    const recorded = createHash('sha256').update('{"enabledPlugins":{"tool@market":true},"theme":"dark"}').digest('hex');
    // Agents, the group plugin files were in then, was ticked.
    await put(home.shadowHome, '.gugu-agent-home.json', { ...marker, offered: undefined, groups: ['settings', 'agents'], files: { 'settings.json#{"omitKeys":["hooks"]}': recorded } });

    expect((await readAgentHomeMarker(home))!.groups).toContain('plugins');
    expect(await pluginStates(home)).toEqual({ 'tool@market': 'userChanged' });
    await follow(home);
    expect(await exists(home.configRoot, 'plugins/cache/market/tool/1.0.0/skills/use/SKILL.md')).toBe(true);
    expect(await pluginStates(home)).toEqual({ 'tool@market': 'unchanged' });
  });

  it.each([['claude', 'settings.json'], ['codex', 'config.toml']] as const)(
    'imports %s plugins and enablement through a linked %s', async (providerId, file) => {
      const home = await agentHome(providerId), user = home.userConfigRoot, dotfiles = join(dirname(user), 'dotfiles');
      if (providerId === 'claude') await claudePlugins(user, { 'tool@market': '1.0.0' });
      else {
        await put(user, file, '[plugins."tool@market"]\nenabled = true\n');
        await put(user, 'plugins/cache/market/tool/1.0.0/skills/use/SKILL.md', 'x');
      }
      await mkdir(dotfiles, { recursive: true });
      await rename(join(user, file), join(dotfiles, file));
      await symlink(join(dotfiles, file), join(user, file));

      expect((await importAgentHome(home, everything)).issues).toEqual([]);

      const managed = await text(home.configRoot, file);
      if (providerId === 'claude') expect(JSON.parse(managed).enabledPlugins).toEqual({ 'tool@market': true });
      else expect(toml.parse(managed).plugins).toEqual({ 'tool@market': { enabled: true } });
      expect(await exists(home.configRoot, 'plugins/cache/market/tool/1.0.0/skills/use/SKILL.md')).toBe(true);
      expect(await pluginStates(home)).toEqual({ 'tool@market': 'unchanged' });
    });

  it('imports from a linked plugins directory, whichever of its two names a record uses', async () => {
    const home = await agentHome('claude'), user = home.userConfigRoot, elsewhere = join(dirname(user), 'kept/plugins');
    await claudePlugins(user, { 'tool@market': '1.0.0' });
    await mkdir(dirname(elsewhere), { recursive: true });
    await rename(join(user, 'plugins'), elsewhere);
    await symlink(elsewhere, join(user, 'plugins'));
    await put(elsewhere, 'known_marketplaces.json', { market: { installLocation: join(await realpath(elsewhere), 'marketplaces/market') } });
    await put(elsewhere, 'marketplaces/market/.claude-plugin/marketplace.json', { name: 'market' });
    // A relative link that leaves the plugin starts from where the directory really is.
    await put(dirname(elsewhere), 'shared/NOTES.md', 'shared');
    await symlink('../../../../../shared/NOTES.md', join(elsewhere, 'cache/market/tool/1.0.0/NOTES.md'));

    expect((await importAgentHome(home, everything)).issues).toEqual([]);

    const managed = home.configRoot;
    expect((await lstat(join(managed, 'plugins'))).isSymbolicLink()).toBe(false);
    expect((await json(managed, 'plugins/installed_plugins.json')).plugins['tool@market'][0].installPath)
      .toBe(join(managed, 'plugins/cache/market/tool/1.0.0'));
    expect((await json(managed, 'plugins/known_marketplaces.json')).market.installLocation).toBe(join(managed, 'plugins/marketplaces/market'));
    expect(await text(managed, 'plugins/cache/market/tool/1.0.0/NOTES.md')).toBe('shared');
    expect((await json(managed, 'settings.json')).enabledPlugins).toEqual({ 'tool@market': true });
  });

  it('never follows a linked plugins directory into a credential store', async () => {
    const home = await agentHome('claude'), user = home.userConfigRoot, store = join(home.osHomeDir, '.ssh/plugins');
    await claudePlugins(user, { 'tool@market': '1.0.0' });
    await mkdir(dirname(store), { recursive: true });
    await rename(join(user, 'plugins'), store);
    await symlink(store, join(user, 'plugins'));

    const { issues } = await importAgentHome(home, everything);

    expect(issues).toContainEqual({ path: 'plugins/installed_plugins.json', reason: 'sensitive' });
    expect(await exists(home.configRoot, 'plugins')).toBe(false);
  });

  it('takes nothing from Gugu while a terminal registry cannot be read', async () => {
    const home = await agentHome('claude'), user = home.userConfigRoot;
    await claudePlugins(user, { 'tool@market': '1.0.0' });
    await importAgentHome(home, everything);
    const before = await text(home.configRoot, 'plugins/installed_plugins.json');
    await put(user, 'plugins/installed_plugins.json', '{ half');

    expect(await pluginStates(home)).toEqual({});
    await follow(home);

    expect(await text(home.configRoot, 'plugins/installed_plugins.json')).toBe(before);
  });

  /**
   * An import made before plugins were items: settings with their enablement and the two registries as they were, the
   * records still naming the terminal's directories, and no plugin files.
   */
  async function earlierImport(home: ResolvedAgentHome, linkedPlugins = false) {
    const user = home.userConfigRoot, recorded: Record<string, string> = {};
    const sha = (value: string) => createHash('sha256').update(value).digest('hex');
    await claudePlugins(user, { 'tool@market': '1.0.0' });
    await put(user, 'plugins/known_marketplaces.json', { market: { installLocation: join(user, 'plugins/marketplaces/market'), lastUpdated: '1' } });
    await put(user, 'plugins/marketplaces/market/.claude-plugin/marketplace.json', { name: 'market' });
    await put(home.configRoot, 'settings.json', await text(user, 'settings.json'));
    recorded['settings.json#{"omitKeys":["hooks"]}'] = sha('{"enabledPlugins":{"tool@market":true},"theme":"dark"}');
    if (linkedPlugins) {
      const elsewhere = join(dirname(user), 'kept-plugins');
      await rename(join(user, 'plugins'), elsewhere);
      await symlink(elsewhere, join(user, 'plugins'));
      await symlink(elsewhere, join(home.configRoot, 'plugins'));
      recorded.plugins = sha(`symlink:${elsewhere}`);
    } else for (const path of ['plugins/installed_plugins.json', 'plugins/known_marketplaces.json']) {
      await put(home.configRoot, path, await text(user, path));
      recorded[path] = sha(await text(user, path));
    }
    await put(home.shadowHome, '.gugu-agent-home.json', { importedAt: new Date().toISOString(), sourceRoot: user, groups: ['settings', 'agents'], files: recorded });
  }
  async function broughtOver(home: ResolvedAgentHome, version: string) {
    const [record] = (await json(home.configRoot, 'plugins/installed_plugins.json')).plugins['tool@market'];
    expect(record.installPath).toBe(join(home.configRoot, `plugins/cache/market/tool/${version}`));
    expect((await json(home.configRoot, 'plugins/known_marketplaces.json')).market.installLocation)
      .toBe(join(home.configRoot, 'plugins/marketplaces/market'));
    expect(await text(home.configRoot, `plugins/cache/market/tool/${version}/skills/use/SKILL.md`)).toBe(`tool@market ${version}`);
  }

  it.each([['1.0.0', false], ['2.0.0', false], ['1.0.0', true], ['2.0.0', true]] as const)(
    'brings an earlier import up to the terminal (now %s, linked plugins directory: %s)', async (version, linked) => {
      const home = await agentHome('claude'), user = home.userConfigRoot;
      await earlierImport(home, linked);
      await claudePlugins(user, { 'tool@market': version });
      await put(user, 'settings.json', { theme: 'light', enabledPlugins: { 'tool@market': true } });
      // Claude copies a plugin recorded outside its root into its own cache; that is not a change made in Gugu.
      await put(home.configRoot, `plugins/cache/market/tool/${version}/harness-copy`, 'x');
      const gugu = await Promise.all(['settings.json', 'plugins/installed_plugins.json'].map((file) => text(home.configRoot, file)));
      await readAgentHomeMarker(home);
      // Converting the record writes nothing while the files are not there: Gugu keeps loading from where it did.
      expect(await Promise.all(['settings.json', 'plugins/installed_plugins.json'].map((file) => text(home.configRoot, file)))).toEqual(gugu);
      const terminal = await text(user, 'plugins/installed_plugins.json');

      await follow(home);

      await broughtOver(home, version);
      expect((await json(home.configRoot, 'settings.json')).theme).toBe('light');
      expect(await text(user, 'plugins/installed_plugins.json')).toBe(terminal);
      expect(await pluginStates(home)).toEqual({ market: 'unchanged', 'tool@market': 'unchanged' });
    });

  it('asks about an earlier import whose plugin record was changed in Gugu as well', async () => {
    const home = await agentHome('claude');
    await earlierImport(home);
    await put(home.configRoot, 'settings.json', { theme: 'dark', enabledPlugins: { 'tool@market': false } });
    await claudePlugins(home.userConfigRoot, { 'tool@market': '2.0.0' });
    await put(home.userConfigRoot, 'settings.json', { theme: 'light', enabledPlugins: { 'tool@market': true } });

    expect((await pluginStates(home))['tool@market']).toBe('bothChanged');
    await follow(home);

    expect((await json(home.configRoot, 'settings.json')).enabledPlugins).toEqual({ 'tool@market': false });
  });

  it.each([
    ['claude', 'plugins'], ['claude', 'plugins/installed_plugins.json'], ['claude', 'plugins/cache'], ['claude', 'settings.json'],
    ['claude', '.'], ['codex', 'plugins'], ['codex', 'config.toml'],
  ] as const)('changes nothing while the %s link at %s leads nowhere', async (providerId, path) => {
    const home = await agentHome(providerId), user = home.userConfigRoot;
    if (providerId === 'claude') await claudePlugins(user, { 'tool@market': '1.0.0' });
    else {
      await put(user, 'config.toml', '[plugins."tool@market"]\nenabled = true\n');
      await put(user, 'plugins/cache/market/tool/1.0.0/skills/use/SKILL.md', 'x');
    }
    const at = path === '.' ? user : join(user, path), kept = join(home.osHomeDir, 'kept');
    await rename(at, kept);
    await symlink(kept, at);
    await importAgentHome(home, everything);
    const files = providerId === 'claude' ? ['settings.json', 'plugins/installed_plugins.json'] : ['config.toml'];
    const gugu = async () => Promise.all([...files, 'plugins/cache/market/tool/1.0.0/skills/use/SKILL.md'].map((file) => text(home.configRoot, file)));
    const before = await gugu();

    await rename(kept, `${kept}.away`);
    expect(Object.values(await pluginStates(home)).filter((state) => state !== 'unchanged')).toEqual([]);
    await follow(home);
    expect(await gugu()).toEqual(before);

    await rename(`${kept}.away`, kept);
    expect(await pluginStates(home)).toEqual({ 'tool@market': 'unchanged' });
  });

  it('leaves an earlier import as it is until the linked plugins directory is back', async () => {
    const home = await agentHome('claude'), user = home.userConfigRoot, elsewhere = join(dirname(user), 'kept-plugins');
    await earlierImport(home, true);
    await claudePlugins(user, { 'tool@market': '2.0.0' });
    const { files } = await json(home.shadowHome, '.gugu-agent-home.json');
    await rename(elsewhere, `${elsewhere}.away`);

    await follow(home);

    expect((await json(home.shadowHome, '.gugu-agent-home.json')).files).toEqual(files);
    expect((await lstat(join(home.configRoot, 'plugins'))).isSymbolicLink()).toBe(true);
    await rename(`${elsewhere}.away`, elsewhere);
    await follow(home);
    await broughtOver(home, '2.0.0');
  });

  it.each([['1.0.0', true], ['1.0.0', false], ['2.0.0', true]] as const)(
    'does not install again a plugin removed inside Gugu (terminal now %s, files left: %s)', async (version, filesLeft) => {
    const home = await agentHome('claude');
    await earlierImport(home);
    // What `claude plugin uninstall` leaves: no enablement and no record, and perhaps the files it had copied.
    await put(home.configRoot, 'settings.json', { theme: 'dark', enabledPlugins: {} });
    await put(home.configRoot, 'plugins/installed_plugins.json', { version: 2, plugins: {} });
    if (filesLeft) await put(home.configRoot, 'plugins/cache/market/tool/1.0.0/skills/use/SKILL.md', 'tool@market 1.0.0');
    await claudePlugins(home.userConfigRoot, { 'tool@market': version });

    expect((await pluginStates(home))['tool@market']).toBe('guguChanged');
    await follow(home);

    expect((await json(home.configRoot, 'plugins/installed_plugins.json')).plugins).toEqual({});
  });

  it('asks about a terminal upgrade once a plugin was installed inside Gugu after an earlier import, and keeps that one', async () => {
    const home = await agentHome('claude');
    await earlierImport(home);
    const { plugins } = await json(home.configRoot, 'plugins/installed_plugins.json');
    const own = [{ scope: 'user', installPath: join(home.configRoot, 'plugins/cache/gugu/own/1.0.0'), version: '1.0.0' }];
    await put(home.configRoot, 'plugins/installed_plugins.json', { version: 2, plugins: { ...plugins, 'own@gugu': own } });
    await put(home.configRoot, 'settings.json', { theme: 'dark', enabledPlugins: { 'tool@market': true, 'own@gugu': true } });
    await claudePlugins(home.userConfigRoot, { 'tool@market': '2.0.0' });

    expect((await pluginStates(home))['tool@market']).toBe('bothChanged');
    await follow(home);
    expect((await json(home.configRoot, 'plugins/installed_plugins.json')).plugins).toEqual({ ...plugins, 'own@gugu': own });

    const asked = (await diffAgentHome(home)).entries.find(({ path }) => path === 'tool@market')!;
    await reimportAgentHome(home, new Set([asked.id]), new Map([[asked.id, asked.revision]]));

    const installed = (await json(home.configRoot, 'plugins/installed_plugins.json')).plugins;
    expect(installed['own@gugu']).toEqual(own);
    expect(installed['tool@market'][0].installPath).toBe(join(home.configRoot, 'plugins/cache/market/tool/2.0.0'));
    expect((await json(home.configRoot, 'settings.json')).enabledPlugins).toEqual({ 'tool@market': true, 'own@gugu': true });
  });

  it.each([false, true])('follows without asking a marketplace update that upgraded no plugin (Claude added one in Gugu: %s)', async (added) => {
    const home = await agentHome('claude'), user = home.userConfigRoot;
    await earlierImport(home);
    // Claude's terminal UI registers its official marketplace by itself, in the same file.
    if (added) await put(home.configRoot, 'plugins/known_marketplaces.json', { ...await json(home.configRoot, 'plugins/known_marketplaces.json'),
      official: { installLocation: join(home.configRoot, 'plugins/marketplaces/official'), lastUpdated: '3' } });
    await put(user, 'plugins/known_marketplaces.json', { market: { installLocation: join(user, 'plugins/marketplaces/market'), lastUpdated: '2' } });

    expect(Object.values(await pluginStates(home))).not.toContain('bothChanged');
    // What was added in Gugu is not something the terminal deleted.
    expect(await pluginStates(home)).not.toHaveProperty('official');
    await follow(home);

    expect((await json(home.configRoot, 'plugins/known_marketplaces.json')).market.lastUpdated).toBe('2');
    expect(await pluginStates(home)).toMatchObject({ market: 'unchanged', 'tool@market': 'unchanged' });
  });

  it('lists a plugin the terminal uninstalled as deleted there, where Gugu had changed its record', async () => {
    const home = await agentHome('claude');
    await earlierImport(home);
    await put(home.configRoot, 'settings.json', { theme: 'gugu', enabledPlugins: { 'tool@market': true } });
    await put(home.userConfigRoot, 'settings.json', { theme: 'dark' });
    await put(home.userConfigRoot, 'plugins/installed_plugins.json', { version: 2, plugins: {} });

    expect((await pluginStates(home))['tool@market']).toBe('userDeleted');
    await follow(home);
    expect((await json(home.configRoot, 'settings.json')).enabledPlugins).toEqual({ 'tool@market': true });
  });
});

/**
 * The other three layouts, as their CLIs leave one plugin (Kimi Code 2.9.1, Qwen Code 0.24.4, agy 1.6.4): Kimi keeps a
 * list whose records name the folder, Qwen and Antigravity load a folder whether or not anything records it.
 */
type Layout = {
  directory: string;
  install: (root: string, name: string, version: string) => Promise<void>;
  disable: (root: string, name: string) => Promise<void>;
  enabled: (root: string, name: string) => Promise<boolean>;
};
const jsonOr = async <T>(root: string, path: string, empty: T): Promise<T> => await exists(root, path) ? json(root, path) : empty;
const agyConfig = { plugins: {} as Record<string, { enabled?: boolean }> };
const layouts: Record<'kimi' | 'qwen' | 'antigravity', Layout> = {
  kimi: {
    directory: 'plugins/managed',
    async install(root, name, version) {
      await put(root, `plugins/managed/${name}/skills/use/SKILL.md`, version);
      const { plugins } = await jsonOr(root, 'plugins/installed.json', { plugins: [] as { id: string }[] });
      const record = { id: name, root: join(root, 'plugins/managed', name), enabled: true, updatedAt: version };
      await put(root, 'plugins/installed.json', { version: 1, plugins: [...plugins.filter((entry) => entry.id !== name), record] });
    },
    async disable(root, name) {
      const file = await json(root, 'plugins/installed.json');
      for (const entry of file.plugins) if (entry.id === name) entry.enabled = false;
      await put(root, 'plugins/installed.json', file);
    },
    enabled: async (root, name) => (await json(root, 'plugins/installed.json')).plugins.find((entry: { id: string }) => entry.id === name).enabled,
  },
  qwen: {
    directory: 'extensions',
    async install(root, name, version) {
      await put(root, `extensions/${name}/skills/use/SKILL.md`, version);
      await put(root, 'extensions/extension-enablement.json', await jsonOr(root, 'extensions/extension-enablement.json', {}));
    },
    async disable(root, name) {
      const rules = await json(root, 'extensions/extension-enablement.json');
      await put(root, 'extensions/extension-enablement.json', { ...rules, [name]: { overrides: ['!/home/me/*'] } });
    },
    enabled: async (root, name) => !(name in await json(root, 'extensions/extension-enablement.json')),
  },
  antigravity: {
    directory: 'config/plugins',
    async install(root, name, version) {
      await put(root, `config/plugins/${name}/skills/use/SKILL.md`, version);
      const { imports } = await jsonOr(root, 'config/import_manifest.json', { imports: [] as { name: string }[] });
      await put(root, 'config/import_manifest.json', { imports: [...imports.filter((entry) => entry.name !== name),
        { name, source: 'antigravity', importedAt: version }] });
    },
    async disable(root, name) {
      const config = await jsonOr(root, 'config/config.json', agyConfig);
      await put(root, 'config/config.json', { ...config, plugins: { ...config.plugins, [name]: { enabled: false } } });
    },
    enabled: async (root, name) => (await jsonOr(root, 'config/config.json', agyConfig)).plugins[name]?.enabled !== false,
  },
};
const others = ['kimi', 'qwen', 'antigravity'] as const;

describe('a checkout inside a plugin', () => {
  it('copies `.git` and does not compare it', async () => {
    const home = await agentHome('claude');
    await claudePlugins(home.userConfigRoot, { 'tool@market': '1.0.0' });
    const index = 'plugins/cache/market/tool/1.0.0/.git/index';
    await put(home.userConfigRoot, index, 'one clone');
    await importAgentHome(home, everything);
    expect(await text(home.configRoot, index)).toBe('one clone');
    await put(home.userConfigRoot, index, 'another clone');
    expect(await pluginStates(home)).toEqual({ 'tool@market': 'unchanged' });
  });
});

describe('plugin layouts that differ from the marketplace one', () => {
  const skill = (layout: Layout, name: string) => `${layout.directory}/${name}/skills/use/SKILL.md`;

  it.each(others)('brings and follows a %s plugin beside one installed inside Gugu', async (providerId) => {
    const home = await agentHome(providerId), user = home.userConfigRoot, managed = home.configRoot, layout = layouts[providerId];
    await layout.install(managed, 'own', 'gugu');
    await layout.install(user, 'tool', '1.0.0');

    const { issues } = await importAgentHome(home, everything);

    expect(issues).toEqual([]);
    expect(await text(managed, skill(layout, 'tool'))).toBe('1.0.0');
    expect(await pluginStates(home)).toEqual({ tool: 'unchanged' });

    await layout.install(user, 'tool', '2.0.0');
    await layout.disable(user, 'tool');
    expect(await pluginStates(home)).toEqual({ tool: 'userChanged' });
    await follow(home);

    expect(await text(managed, skill(layout, 'tool'))).toBe('2.0.0');
    expect(await layout.enabled(managed, 'tool')).toBe(false);
    expect(await layout.enabled(managed, 'own')).toBe(true);
    expect(await text(managed, skill(layout, 'own'))).toBe('gugu');
    expect(await pluginStates(home)).toEqual({ tool: 'unchanged' });
  });

  it.each(['qwen', 'antigravity'] as const)('brings a %s plugin that only its folder records', async (providerId) => {
    const home = await agentHome(providerId), layout = layouts[providerId];
    await put(home.userConfigRoot, skill(layout, 'bare'), 'x');
    await importAgentHome(home, everything);
    expect(await text(home.configRoot, skill(layout, 'bare'))).toBe('x');
    expect(await pluginStates(home)).toEqual({ bare: 'unchanged' });
  });

  it.each(others)('changes nothing while the %s plugin folders are a link leading nowhere', async (providerId) => {
    const home = await agentHome(providerId), user = home.userConfigRoot, layout = layouts[providerId];
    await layout.install(user, 'tool', '1.0.0');
    const at = join(user, layout.directory), kept = join(home.osHomeDir, 'kept');
    await rename(at, kept);
    await symlink(kept, at);
    await importAgentHome(home, everything);

    await rename(kept, `${kept}.away`);
    expect(Object.values(await pluginStates(home)).filter((state) => state !== 'unchanged')).toEqual([]);
    await follow(home);

    expect(await text(home.configRoot, skill(layout, 'tool'))).toBe('1.0.0');
  });

  // Qwen keeps its own files in the folder its extensions are listed from, and dotfiles setups link them.
  it.each(['extension-enablement.json', 'marketplaces.json', 'extension-preferences.json'])(
    'takes no plugin from a linked %s beside the Qwen extensions', async (file) => {
      const home = await agentHome('qwen'), user = home.userConfigRoot, kept = join(home.osHomeDir, file);
      await put(user, 'extensions/demo/qwen-extension.json', { name: 'demo' });
      await put(home.osHomeDir, file, { demo: { overrides: ['!/*'] } });
      await symlink(kept, join(user, 'extensions', file));

      const { marker, issues } = await importAgentHome(home, everything);

      expect(issues).toEqual([]);
      expect(Object.keys(marker.files).filter((id) => id.startsWith('#{"plugin":'))).toEqual(['#{"plugin":"demo"}']);
      expect(await text(home.configRoot, 'extensions/demo/qwen-extension.json')).toBe('{"name":"demo"}');
      // The two declared files arrive; a file nothing declares is not brought.
      expect(await exists(home.configRoot, `extensions/${file}`)).toBe(file !== 'extension-preferences.json');
      if (file === 'extension-enablement.json') {
        // A linked registry is followed: Gugu holds the file itself.
        expect((await lstat(join(home.configRoot, 'extensions', file))).isSymbolicLink()).toBe(false);
        expect(await json(home.configRoot, `extensions/${file}`)).toEqual({ demo: { overrides: ['!/*'] } });
      }
      expect(await pluginStates(home)).toEqual({ demo: 'unchanged',
        ...(file === 'marketplaces.json' ? { [`extensions/${file}`]: 'unchanged' } : {}) });
    });

  it.each(['qwen', 'antigravity'] as const)('takes a link to a directory among the %s plugins as one', async (providerId) => {
    const home = await agentHome(providerId), layout = layouts[providerId], checkout = join(home.osHomeDir, 'checkout');
    await put(checkout, 'skills/use/SKILL.md', 'x');
    await mkdir(join(home.userConfigRoot, layout.directory), { recursive: true });
    await symlink(checkout, join(home.userConfigRoot, layout.directory, 'linked'));

    await importAgentHome(home, everything);

    expect(await text(home.configRoot, skill(layout, 'linked'))).toBe('x');
    expect(await pluginStates(home)).toEqual({ linked: 'unchanged' });
  });

  it('refuses a registry that names its members by a field without saying where the list is', () => {
    const paths = (entry: object) => PLUGIN_CAPABILITIES.sessionBundle.descriptorSchema.safeParse({ ...kimiSessionBundleDescriptor, configRoot: {
      ...kimiSessionBundleDescriptor.configRoot, importGroups: [{ id: 'plugins', paths: [entry], evidence: 'x' }] } });
    expect(paths({ path: 'a.json', entries: 'plugins', nameField: 'id' }).error?.issues).toBeUndefined();
    for (const entry of [{ path: 'a.json', nameField: 'id' }, { path: 'a.json', entries: '', nameField: 'id' }])
      expect(paths(entry).success, JSON.stringify(entry)).toBe(false);
  });

  it('points a Kimi record into Gugu and drops the folder an update moved away from', async () => {
    const home = await agentHome('kimi'), user = home.userConfigRoot, managed = home.configRoot;
    await layouts.kimi.install(user, 'tool', '1.0.0');
    await importAgentHome(home, everything);
    const record = async () => (await json(managed, 'plugins/installed.json')).plugins[0];
    expect((await record()).root).toBe(join(managed, 'plugins/managed/tool'));

    // Kimi Code publishes beside a folder that is in use, and the record names the new one.
    await put(user, 'plugins/managed/tool~1a2b3c4d/skills/use/SKILL.md', '2.0.0');
    await rm(join(user, 'plugins/managed/tool'), { recursive: true });
    await put(user, 'plugins/installed.json', { version: 1, plugins: [{ id: 'tool', root: join(user, 'plugins/managed/tool~1a2b3c4d'), enabled: true }] });
    await follow(home);

    expect((await record()).root).toBe(join(managed, 'plugins/managed/tool~1a2b3c4d'));
    expect(await text(managed, 'plugins/managed/tool~1a2b3c4d/skills/use/SKILL.md')).toBe('2.0.0');
    expect(await exists(managed, 'plugins/managed/tool')).toBe(false);
    expect(await pluginStates(home)).toEqual({ tool: 'unchanged' });
  });

  it('takes no folder from a name or record that leads out of the plugin directory', async () => {
    const home = await agentHome('antigravity'), user = home.userConfigRoot;
    await put(user, 'config/import_manifest.json', { imports: [{ name: '../../escape' }, { name: '..' }] });
    await put(user, 'escape/file', 'x');
    await importAgentHome(home, everything);
    expect(await exists(dirname(home.configRoot), 'escape')).toBe(false);
    expect(await exists(home.configRoot, 'escape')).toBe(false);
  });

  it('brings an earlier Kimi import, which left the records pointing at the terminal, over to Gugu', async () => {
    const home = await agentHome('kimi'), user = home.userConfigRoot, managed = home.configRoot;
    await layouts.kimi.install(user, 'tool', '1.0.0');
    // What the earlier import did: everything under plugins/, file by file, as part of agents and commands.
    const files: Record<string, string> = {};
    for (const path of ['plugins/installed.json', 'plugins/managed/tool/skills/use/SKILL.md']) {
      const content = await text(user, path);
      await put(managed, path, content);
      files[path] = createHash('sha256').update(content).digest('hex');
    }
    await put(home.shadowHome, '.gugu-agent-home.json', { importedAt: new Date().toISOString(), sourceRoot: user, groups: ['settings', 'agents'], files });

    // Gugu holds the same files already: the upgrade itself points the record at them.
    expect(await pluginStates(home)).toEqual({ tool: 'unchanged' });

    expect((await json(managed, 'plugins/installed.json')).plugins[0].root).toBe(join(managed, 'plugins/managed/tool'));
    expect(await pluginStates(home)).toEqual({ tool: 'unchanged' });
    expect(Object.keys((await readAgentHomeMarker(home))!.files)).toEqual(['#{"plugin":"tool"}']);
  });
});

describe('an upgraded record counts only what the earlier import took', () => {
  const hook = { Stop: [{ hooks: [{ type: 'command', command: 'echo added-later' }] }] };
  const server = '[mcp_servers.added]\ncommand = "later"\n';
  /** The record of a settings-only import made with the declaration released before plugins were items. */
  async function earlierImport(providerId: 'claude' | 'codex', file: string, omitKeys: string[], content: string) {
    const home = await agentHome(providerId);
    const released = { ...home, importGroups: home.importGroups.map((group) => group.id !== 'settings' ? group
      : { ...group, paths: [{ path: file, omitKeys }] }) };
    await put(home.userConfigRoot, file, content);
    await importAgentHome(released, { groups: new Set(['settings']) });
    return home;
  }
  /** What sync and Refresh take: added or changed in the terminal, in a group that counts as imported. */
  async function sync(home: ResolvedAgentHome) {
    const imported = (await scanAgentHome(home)).groups.filter((group) => group.imported).map(({ id }) => id);
    const entries = (await diffAgentHome(home)).entries.filter(({ group, state }) => imported.includes(group)
      && (state === 'userAdded' || state === 'userChanged'));
    await reimportAgentHome(home, new Set(entries.map(({ id }) => id)), new Map(entries.map(({ id, revision }) => [id, revision])));
  }

  it('leaves hooks unticked, and a hook added in the terminal later stays there', async () => {
    const home = await earlierImport('claude', 'settings.json', ['hooks'], '{"theme":"dark"}');
    expect((await readAgentHomeMarker(home))!.groups).not.toContain('hooks');
    expect((await scanAgentHome(home)).sourceUpdated).toBe(false);
    await put(home.userConfigRoot, 'settings.json', { theme: 'dark', hooks: hook });
    await sync(home);
    expect(await json(home.configRoot, 'settings.json')).toEqual({ theme: 'dark' });
  });

  it('leaves plugins unticked where agents, which held them, was not taken', async () => {
    const home = await earlierImport('claude', 'settings.json', ['hooks'], '{"theme":"dark"}');
    expect((await readAgentHomeMarker(home))!.groups).not.toContain('plugins');
    expect((await scanAgentHome(home)).sourceUpdated).toBe(false);
    await claudePlugins(home.userConfigRoot, { 'tool@market': '1.0.0' });
    await sync(home);
    expect(await exists(home.configRoot, 'plugins/cache/market/tool/1.0.0/skills/use/SKILL.md')).toBe(false);
    expect(await json(home.configRoot, 'settings.json')).toEqual({ theme: 'dark' });
  });

  it('leaves MCP unticked, and a server added in the terminal later stays there', async () => {
    const home = await earlierImport('codex', 'config.toml', ['mcp_servers'], 'model = "a"\n');
    expect((await readAgentHomeMarker(home))!.groups).not.toContain('mcp');
    expect((await scanAgentHome(home)).sourceUpdated).toBe(false);
    await put(home.userConfigRoot, 'config.toml', `model = "a"\n\n${server}`);
    await sync(home);
    expect(toml.parse(await text(home.configRoot, 'config.toml'))).toEqual({ model: 'a' });
  });
});

/** A record from before plugins were a group: which earlier ticks bring them, whether or not there was one then. */
describe('an upgraded record follows plugins where the earlier ticks brought them', () => {
  type Engine = keyof typeof descriptors;
  /** The import declarations released before plugins were a group of their own. */
  function released(home: ResolvedAgentHome, providerId: Engine): ResolvedAgentHome {
    const paths: Partial<Record<Engine, Record<string, ResolvedAgentHome['importGroups'][number]['paths']>>> = {
      claude: {
        settings: [{ path: 'settings.json', omitKeys: ['hooks'] }, { path: 'settings.local.json', omitKeys: ['hooks'] }],
        agents: ['agents/', 'commands/', 'plugins/'],
      },
      codex: { settings: [{ path: 'config.toml', omitKeys: ['mcp_servers'] }] },
      kimi: { agents: ['agents/', 'plugins/'] },
    };
    return {
      ...home,
      importGroups: home.importGroups.filter((group) => group.id !== 'plugins')
        .map((group) => ({ ...group, paths: paths[providerId]?.[group.id] ?? group.paths })),
      carryExclusions: providerId === 'claude' ? [...home.carryExclusions, 'plugins/cache', 'plugins/marketplaces'] : home.carryExclusions,
    };
  }
  const file: Record<Engine, (plugin: string) => string> = {
    claude: (plugin) => `plugins/cache/market/${plugin}/1.0.0/skills/use/SKILL.md`,
    codex: (plugin) => `plugins/cache/market/${plugin}/1.0.0/skills/use/SKILL.md`,
    kimi: (plugin) => `plugins/managed/${plugin}/skills/use/SKILL.md`,
    qwen: (plugin) => `extensions/${plugin}/skills/use/SKILL.md`,
    antigravity: (plugin) => `config/plugins/${plugin}/skills/use/SKILL.md`,
  };
  /** The terminal as its CLI leaves it with these plugins installed. */
  async function terminal(home: ResolvedAgentHome, providerId: Engine, plugins: string[]) {
    const user = home.userConfigRoot;
    if (providerId === 'claude') {
      if (plugins.length) await claudePlugins(user, Object.fromEntries(plugins.map((plugin) => [`${plugin}@market`, '1.0.0'])));
      else await put(user, 'settings.json', { theme: 'dark' });
    } else if (providerId === 'codex') {
      await put(user, 'config.toml', `model = "a"\n${plugins.map((plugin) => `\n[plugins."${plugin}@market"]\nenabled = true\n`).join('')}`);
      for (const plugin of plugins) await put(user, file.codex(plugin), plugin);
    } else {
      await put(user, providerId === 'kimi' ? 'config.toml' : providerId === 'qwen' ? 'settings.json' : 'antigravity-cli/settings.json',
        providerId === 'kimi' ? 'default_model = "a"\n' : {});
      for (const plugin of plugins) await layouts[providerId].install(user, plugin, '1.0.0');
    }
  }
  async function sync(home: ResolvedAgentHome) {
    const imported = (await scanAgentHome(home)).groups.filter((group) => group.imported).map(({ id }) => id);
    const entries = (await diffAgentHome(home)).entries.filter(({ group, state }) => imported.includes(group)
      && (state === 'userAdded' || state === 'userChanged'));
    await reimportAgentHome(home, new Set(entries.map(({ id }) => id)), new Map(entries.map(({ id, revision }) => [id, revision])));
  }

  const table: [Engine, ResolvedAgentHome['importGroups'][number]['id'][], boolean][] = [
    ['claude', ['settings'], true],
    ['claude', ['agents'], false],
    ['claude', ['settings', 'agents'], true],
    ['claude', ['settings', 'mcp', 'rules', 'skills', 'agents'], true],
    // As on dev, where `[plugins]` in config.toml was part of the settings.
    ['codex', ['settings'], true],
    ['codex', ['mcp', 'rules', 'skills'], false],
    ['codex', ['settings', 'mcp', 'rules', 'skills'], true],
    ['kimi', ['settings'], false],
    ['kimi', ['agents'], true],
    ['kimi', ['settings', 'rules', 'skills', 'agents'], true],
    ['qwen', ['settings', 'mcp', 'rules', 'skills'], false],
    ['antigravity', ['settings', 'skills', 'hooks', 'mcp'], false],
  ];
  it.each(table.flatMap((row) => [[...row, true], [...row, false]] as const))(
    '%s with %j ticked: plugins follow %s (one installed at import: %s)', async (providerId, ticked, follows, installed) => {
      const home = await agentHome(providerId);
      await terminal(home, providerId, installed ? ['tool'] : []);
      await importAgentHome(released(home, providerId), { groups: new Set(ticked) });
      const record = await json(home.shadowHome, '.gugu-agent-home.json');
      delete record.offered;
      await put(home.shadowHome, '.gugu-agent-home.json', record);

      expect((await readAgentHomeMarker(home))!.groups.includes('plugins')).toBe(follows);
      // The first sync, nothing changed in the terminal.
      await sync(home);
      if (installed) expect(await exists(home.configRoot, file[providerId]('tool'))).toBe(follows);
      await terminal(home, providerId, installed ? ['tool', 'late'] : ['late']);
      await sync(home);
      expect(await exists(home.configRoot, file[providerId]('late'))).toBe(follows);
    });

  it('keeps plugins unticked on a record made since they are a group', async () => {
    const home = await agentHome('claude');
    await terminal(home, 'claude', ['tool']);
    await importAgentHome(home, { groups: new Set(['settings', 'agents']) });
    expect((await readAgentHomeMarker(home))!.groups).toEqual(['settings', 'agents']);
    await sync(home);
    expect(await exists(home.configRoot, file.claude('tool'))).toBe(false);
  });
});

/** What the terminal turns off stops in Gugu, whether or not Plugins counts as ticked; what it adds does not. */
describe('a plugin switched off in the terminal is switched off in Gugu', () => {
  type Engine = 'claude' | 'codex' | 'kimi';
  async function install(home: ResolvedAgentHome, engine: Engine, plugins: Record<string, boolean>) {
    const user = home.userConfigRoot, names = Object.keys(plugins);
    if (engine === 'claude') {
      await claudePlugins(user, Object.fromEntries(names.map((name) => [`${name}@market`, '1.0.0'])));
      const settings = await json(user, 'settings.json');
      for (const name of names) settings.enabledPlugins[`${name}@market`] = plugins[name];
      await put(user, 'settings.json', settings);
    } else if (engine === 'codex') {
      await put(user, 'config.toml', `model = "a"\n${names.map((name) => `\n[plugins."${name}@market"]\nenabled = ${plugins[name]}\n`).join('')}`);
      for (const name of names) await put(user, `plugins/cache/market/${name}/1.0.0/skills/use/SKILL.md`, name);
    } else {
      await put(user, 'config.toml', 'default_model = "a"\n');
      await put(user, 'plugins/installed.json', { version: 1, plugins: names.map((name) => (
        { id: name, root: join(user, 'plugins/managed', name), enabled: plugins[name] })) });
      for (const name of names) await put(user, `plugins/managed/${name}/skills/use/SKILL.md`, name);
    }
  }
  /** The plugins Gugu's copy would load. */
  async function loaded(home: ResolvedAgentHome, engine: Engine): Promise<string[]> {
    const gugu = home.configRoot;
    const read = async (path: string) => await exists(gugu, path) ? text(gugu, path) : '';
    if (engine === 'kimi') {
      const list: { id: string; enabled: boolean }[] = JSON.parse(await read('plugins/installed.json') || '{"plugins":[]}').plugins;
      return list.filter(({ enabled }) => enabled).map(({ id }) => id);
    }
    const members: [string, unknown][] = Object.entries((engine === 'claude'
      ? JSON.parse(await read('settings.json') || '{}').enabledPlugins
      : toml.parse(await read('config.toml')).plugins) ?? {});
    return members.filter(([, value]) => value === true || (value as { enabled?: boolean }).enabled === true)
      .map(([name]) => name.split('@')[0]!);
  }
  async function sync(home: ResolvedAgentHome) {
    const imported = (await scanAgentHome(home)).groups.filter((group) => group.imported).map(({ id }) => id);
    const entries = (await diffAgentHome(home)).entries.filter(({ group, state }) => imported.includes(group)
      && (state === 'userAdded' || state === 'userChanged'));
    await reimportAgentHome(home, new Set(entries.map(({ id }) => id)), new Map(entries.map(({ id, revision }) => [id, revision])));
  }
  /** A record made before plugins were a group, with what its CLI left in Gugu. */
  async function earlier(
    engine: Engine, ticked: ResolvedAgentHome['importGroups'][number]['id'][],
    plugins: Record<string, boolean> = { tool: true }, seed?: (user: string) => Promise<void>,
  ) {
    const home = await agentHome(engine);
    const paths: Partial<Record<Engine, Record<string, ResolvedAgentHome['importGroups'][number]['paths']>>> = {
      claude: { settings: [{ path: 'settings.json', omitKeys: ['hooks'] }], agents: ['agents/', 'commands/', 'plugins/'] },
      codex: { settings: [{ path: 'config.toml', omitKeys: ['mcp_servers'] }] },
      kimi: { agents: ['agents/', 'plugins/'] },
    };
    const released = { ...home, importGroups: home.importGroups.filter((group) => group.id !== 'plugins')
      .map((group) => ({ ...group, paths: paths[engine]?.[group.id] ?? group.paths })) };
    await install(home, engine, plugins);
    await seed?.(home.userConfigRoot);
    await importAgentHome(released, { groups: new Set(ticked) });
    const record = await json(home.shadowHome, '.gugu-agent-home.json');
    delete record.offered;
    delete record.switches;
    await put(home.shadowHome, '.gugu-agent-home.json', record);
    return home;
  }
  async function current(engine: Engine) {
    const home = await agentHome(engine);
    await install(home, engine, { tool: true });
    await importAgentHome(home, { groups: new Set(['settings', 'plugins']) });
    return home;
  }

  const rows: [string, Engine, () => Promise<ResolvedAgentHome>, boolean][] = [
    ['claude, Settings only', 'claude', () => earlier('claude', ['settings']), true],
    ['claude, Settings and agents', 'claude', () => earlier('claude', ['settings', 'agents']), true],
    ['claude, Plugins ticked', 'claude', () => current('claude'), true],
    ['codex, Settings', 'codex', () => earlier('codex', ['settings']), true],
    ['codex, Plugins ticked', 'codex', () => current('codex'), true],
    ['kimi, agents', 'kimi', () => earlier('kimi', ['agents']), true],
    ['kimi, Plugins ticked', 'kimi', () => current('kimi'), true],
  ];
  const settingsFile = { claude: 'settings.json', codex: 'config.toml', kimi: 'config.toml' };
  async function changeSetting(home: ResolvedAgentHome, engine: Engine) {
    const path = settingsFile[engine], gugu = home.configRoot;
    if (engine === 'claude') await put(gugu, path, { ...await json(gugu, path), outputStyle: 'gugu' });
    else await put(gugu, path, `personality = "gugu"\n${await text(gugu, path)}`);
  }
  async function switchInGugu(home: ResolvedAgentHome, engine: Engine, name: string, on: boolean) {
    const gugu = home.configRoot;
    if (engine === 'claude') {
      const settings = await json(gugu, 'settings.json');
      settings.enabledPlugins[`${name}@market`] = on;
      await put(gugu, 'settings.json', settings);
    } else if (engine === 'codex') {
      const config = toml.parse(await text(gugu, 'config.toml')) as { plugins?: Record<string, unknown> };
      config.plugins = { ...config.plugins, [`${name}@market`]: { enabled: on } };
      await put(gugu, 'config.toml', toml.stringify(config as Parameters<typeof toml.stringify>[0]));
    } else {
      const registry = await json(gugu, 'plugins/installed.json');
      const list = registry.plugins as { id: string; enabled: boolean; root: string }[];
      const entry = list.find(({ id }) => id === name);
      if (entry) entry.enabled = on;
      else list.push({ id: name, root: join(gugu, 'plugins/managed', name), enabled: on });
      await put(gugu, 'plugins/installed.json', registry);
    }
  }
  // Gugu's copy changed before an upgraded record is first read leaves it no baseline; changed after, it is as any record.
  describe.each(['claude', 'codex', 'kimi'] as const)('%s: a plugin disabled or uninstalled in the terminal', (engine) => {
    it.each([
      ['an upgraded', 'as imported', 'follows'],
      ['an upgraded', 'changed', 'stays'],
      ['a new', 'as imported', 'follows'],
      ['a new', 'changed', 'follows'],
    ] as const)('on %s record with Gugu %s, %s', async (record, gugu, result) => {
      for (const edit of ['disabled', 'uninstalled'] as const) {
        for (const synced of [false, true]) {
          const home = record === 'a new' ? await current(engine)
            : await earlier(engine, engine === 'kimi' ? ['settings', 'agents'] : ['settings']);
          if (synced) await sync(home);
          if (gugu === 'changed') await changeSetting(home, engine);
          await install(home, engine, edit === 'disabled' ? { tool: false } : {});
          await sync(home);
          await sync(home);
          // Kimi records a plugin in installed.json alone: a setting changed beside it is not that record changed.
          expect(await loaded(home, engine), `${edit}, synced first: ${synced}`)
            .toEqual(result === 'follows' || synced || engine === 'kimi' ? [] : ['tool']);
        }
      }
    });
  });

  // Codex's terminal UI writes keys of its own; that is no change of the person's.
  const firstStart = '\n[tui]\nscreen_reader_detection_done = true\n';
  it.each<[string, 'follows' | 'stays', (config: string) => string]>([
    ['the key Codex writes on first start', 'follows', (config) => config + firstStart],
    ['animations off beside that key, which a person may have set as well', 'stays', (config) => `${config}${firstStart}animations = false\n`],
    ['the start counter Codex keeps', 'follows', (config) => `${config}\n[tui.model_availability_nux]\n"gpt-6" = 2\n`],
    ['animations on beside that key', 'stays', (config) => `${config}${firstStart}animations = true\n`],
    ['that key beside another the person set in the same table', 'stays', (config) => `${config}${firstStart}notifications = false\n`],
    ['that key and a setting of the person', 'stays', (config) => `personality = "gugu"\n${config}${firstStart}`],
    ['animations off without that key', 'stays', (config) => `${config}\n[tui]\nanimations = false\n`],
  ])('takes %s on an upgraded Codex record: a terminal disable %s', async (_change, result, change) => {
    for (const synced of [false, true]) {
      const home = await earlier('codex', ['settings']);
      if (synced) await sync(home);
      await put(home.configRoot, 'config.toml', change(await text(home.configRoot, 'config.toml')));
      await install(home, 'codex', { tool: false });
      await sync(home);
      await sync(home);
      expect(await loaded(home, 'codex'), `synced first: ${synced}`).toEqual(result === 'follows' || synced ? [] : ['tool']);
    }
  });

  it('leaves a Codex counter the terminal already holds out of the comparison once the record is current', async () => {
    const home = await earlier('codex', ['settings'], { tool: true }, async (user) => put(user, 'config.toml',
      `${await text(user, 'config.toml')}${firstStart}\n[tui.model_availability_nux]\n"gpt-6" = 1\n`));
    await sync(home);
    const config = await text(home.configRoot, 'config.toml');
    await put(home.configRoot, 'config.toml', config.replace('"gpt-6" = 1', '"gpt-6" = 2'));
    await install(home, 'codex', { tool: false });
    await sync(home);
    expect(await loaded(home, 'codex')).toEqual([]);
  });

  it('keeps animations turned off in Gugu when the terminal then changes another setting', async () => {
    const home = await current('codex');
    await put(home.configRoot, 'config.toml', `${await text(home.configRoot, 'config.toml')}${firstStart}animations = false\n`);
    await put(home.userConfigRoot, 'config.toml', `personality = "terminal"\n${await text(home.userConfigRoot, 'config.toml')}`);
    await sync(home);
    expect(await text(home.configRoot, 'config.toml')).toContain('animations = false');
  });

  // Only whole-file hashes were recorded, so a counter Codex has raised since cannot be told from a change.
  it('asks about a plugin disabled in the terminal when an upgraded Codex record is no longer recognised', async () => {
    const counter = (starts: number) => `\n[tui.model_availability_nux]\n"gpt-6" = ${starts}\n`;
    const home = await earlier('codex', ['settings'], { tool: true }, async (user) => put(user, 'config.toml',
      `${await text(user, 'config.toml')}${firstStart}`));
    await put(home.configRoot, 'config.toml', `${await text(home.configRoot, 'config.toml')}${counter(1)}`);
    await put(home.userConfigRoot, 'config.toml',
      (await text(home.userConfigRoot, 'config.toml')).replace('enabled = true', 'enabled = false'));
    await sync(home);
    expect(await loaded(home, 'codex')).toEqual(['tool']);
    const asked = (await diffAgentHome(home)).entries.find(({ path }) => path === 'tool@market')!;
    expect(asked).toMatchObject({ state: 'bothChanged', switchedOff: true });
    await reimportAgentHome(home, new Set([asked.id]), new Map([[asked.id, asked.revision]]));
    expect(await loaded(home, 'codex')).toEqual([]);
  });

  it.each(['claude', 'codex', 'kimi'] as const)('asks before switching on again a %s plugin edited in Gugu and switched off', async (engine) => {
    const home = await current(engine);
    const directory = engine === 'kimi' ? 'plugins/managed/tool' : 'plugins/cache/market/tool/1.0.0';
    await put(home.configRoot, `${directory}/extra.md`, 'mine');
    await install(home, engine, { tool: false });
    await sync(home);
    expect(await loaded(home, engine)).toEqual([]);
    await install(home, engine, { tool: true });
    await sync(home);
    expect(await loaded(home, engine)).toEqual([]);
    expect(Object.values(await pluginStates(home))).toEqual(['bothChanged']);
    expect(await text(home.configRoot, `${directory}/extra.md`)).toBe('mine');
  });

  it.each(['unchanged', 'updated'] as const)('keeps a Kimi plugin file edited or removed in Gugu, the terminal\'s %s', async (terminal) => {
    const file = 'plugins/managed/tool/skills/use/SKILL.md';
    for (const edit of ['edited', 'removed'] as const) {
      const home = await earlier('kimi', ['agents']);
      if (edit === 'edited') await put(home.configRoot, file, 'mine');
      else await rm(join(home.configRoot, file));
      if (terminal === 'updated') await put(home.userConfigRoot, file, 'theirs v2');
      await sync(home);
      await sync(home);
      expect(await exists(home.configRoot, file) && await text(home.configRoot, file), edit)
        .toBe(edit === 'edited' ? 'mine' : false);
      expect((await diffAgentHome(home)).entries.find(({ path }) => path === 'tool')?.state).toBe('bothChanged');
    }
  });

  it('takes a Gugu registry it cannot read at the upgrade for unknown, not removed', async () => {
    const home = await earlier('codex', ['settings']);
    const good = await text(home.configRoot, 'config.toml');
    await put(home.configRoot, 'config.toml', `${good}\n[broken\n`);
    await diffAgentHome(home);
    await put(home.configRoot, 'config.toml', good);
    await sync(home);
    expect((await diffAgentHome(home)).entries.find(({ path }) => path === 'tool@market')?.state).toBe('unchanged');
  });

  it('switches a plugin off without replacing what the person added to its record', async () => {
    const home = await current('codex');
    const added = (await text(home.configRoot, 'config.toml')).replace('enabled = true', 'enabled = true\nnote = "mine"');
    await put(home.configRoot, 'config.toml', added);
    await install(home, 'codex', { tool: false });
    await sync(home);
    const config = toml.parse(await text(home.configRoot, 'config.toml')) as { plugins: Record<string, unknown> };
    expect(config.plugins['tool@market']).toEqual({ enabled: false, note: 'mine' });
  });

  async function guguSettings(home: ResolvedAgentHome, edit: (plugins: Record<string, boolean>) => void) {
    const settings = await json(home.configRoot, 'settings.json');
    edit(settings.enabledPlugins);
    await put(home.configRoot, 'settings.json', settings);
  }
  it.each<[string, 'follows' | 'stays', (home: ResolvedAgentHome) => Promise<unknown>]>([
    ['nothing', 'follows', async () => {}],
    // Only the files that record the plugin count.
    ['an imported file edited', 'follows', (home) => put(home.configRoot, 'CLAUDE.md', 'mine')],
    ['an imported file removed', 'follows', (home) => rm(join(home.configRoot, 'CLAUDE.md'))],
    ['a setting changed', 'stays', (home) => changeSetting(home, 'claude')],
    ['a settings file added that does not name the plugin', 'follows', (home) => put(home.configRoot, 'settings.local.json', { outputStyle: 'gugu' })],
    ['another plugin switched', 'stays', (home) => guguSettings(home, (plugins) => { plugins['other@market'] = false; })],
    ['a plugin installed', 'stays', (home) => guguSettings(home, (plugins) => { plugins['own@market'] = true; })],
    ['a plugin removed', 'stays', (home) => guguSettings(home, (plugins) => { delete plugins['other@market']; })],
    ['a rules file added', 'follows', (home) => put(home.configRoot, 'rules/own.md', 'mine')],
    ['a skill added', 'follows', (home) => put(home.configRoot, 'skills/own/SKILL.md', 'mine')],
  ])('counts %s in Gugu on an upgraded record: a terminal disable %s', async (_change, result, change) => {
    for (const synced of [false, true]) {
      const home = await earlier('claude', ['settings', 'rules', 'agents'], { tool: true, other: true },
        (user) => put(user, 'CLAUDE.md', 'theirs'));
      if (synced) await sync(home);
      await change(home);
      await install(home, 'claude', { tool: false, other: true });
      await sync(home);
      await sync(home);
      expect((await loaded(home, 'claude')).includes('tool'), `synced first: ${synced}`).toBe(result === 'stays' && !synced);
    }
  });

  it.each(['claude', 'codex', 'kimi'] as const)('switches a %s plugin the terminal switched off and on again back on', async (engine) => {
    const home = await earlier(engine, engine === 'kimi' ? ['agents'] : ['settings']);
    await sync(home);
    await install(home, engine, { tool: false });
    await sync(home);
    await install(home, engine, { tool: true });
    await sync(home);
    expect(await loaded(home, engine)).toEqual(['tool']);
  });

  it.each([false, true])('keeps a Kimi plugin switched %s inside Gugu before the upgrade', async (on) => {
    const home = await agentHome('kimi');
    await install(home, 'kimi', { tool: !on });
    const released = { ...home, importGroups: home.importGroups.filter((group) => group.id !== 'plugins')
      .map((group) => group.id === 'agents' ? { ...group, paths: ['agents/', 'plugins/'] } : group) };
    await importAgentHome(released, { groups: new Set(['agents']) });
    const record = await json(home.shadowHome, '.gugu-agent-home.json');
    delete record.offered;
    delete record.switches;
    await put(home.shadowHome, '.gugu-agent-home.json', record);
    await switchInGugu(home, 'kimi', 'tool', on);

    await sync(home);
    await sync(home);

    expect(await loaded(home, 'kimi')).toEqual(on ? ['tool'] : []);
  });
  describe.each(rows)('%s', (_name, engine, imported, takesNew) => {
    it.each(['disabled', 'uninstalled'] as const)('%s before the first sync or after it', async (edit) => {
      for (const synced of [false, true]) {
        const home = await imported();
        if (synced) await sync(home);
        await install(home, engine, edit === 'disabled' ? { tool: false } : {});
        await sync(home);
        expect(await loaded(home, engine), `synced first: ${synced}`).toEqual([]);
      }
    });

    it(`one installed afterwards ${takesNew ? 'follows' : 'stays in the terminal'}`, async () => {
      const home = await imported();
      await sync(home);
      await install(home, engine, { tool: true, late: true });
      await sync(home);
      expect((await loaded(home, engine)).includes('late')).toBe(takesNew);
    });
  });

  it('keeps what was changed in Gugu, and a plugin in use there, when a changed record is converted', async () => {
    const home = await earlier('codex', ['settings']);
    const mine = (await text(home.configRoot, 'config.toml')).replace('enabled = true', 'enabled = true\nnote = "mine"');
    await put(home.configRoot, 'config.toml', mine);
    await install(home, 'codex', { tool: false });
    await sync(home);
    expect(await text(home.configRoot, 'config.toml')).toBe(mine);
    expect((await diffAgentHome(home)).entries.find(({ path }) => path === 'tool@market'))
      .toMatchObject({ state: 'bothChanged', switchedOff: true });
  });

  it('keeps a plugin switched on inside Gugu that the terminal had off', async () => {
    const home = await agentHome('claude');
    await install(home, 'claude', { tool: false });
    await importAgentHome(home, { groups: new Set(['settings', 'plugins']) });
    const settings = await json(home.configRoot, 'settings.json');
    settings.enabledPlugins['tool@market'] = true;
    await put(home.configRoot, 'settings.json', settings);
    await sync(home);
    expect(await loaded(home, 'claude')).toEqual(['tool']);
  });

  it('takes no unreadable terminal registry for an uninstall', async () => {
    const home = await earlier('claude', ['settings']);
    await sync(home);
    await put(home.userConfigRoot, 'settings.json', '{ not json');
    await sync(home);
    expect(await loaded(home, 'claude')).toEqual(['tool']);
  });
});
