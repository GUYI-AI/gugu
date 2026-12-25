import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { diffAgentHome, importAgentHome, resolveAgentHome } from '@gugu/session-core/agents/plugins/helpers';
import { claudeSessionBundleDescriptor } from './claude/session-bundle';
import { codexSessionBundleDescriptor } from './codex/session-bundle';

vi.mock('@gugu/core/shared/region', () => ({ CN_BUILD: false }));

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

async function fixture(providerId: 'claude' | 'codex') {
  const root = await mkdtemp(join(tmpdir(), 'plugin-import-'));
  roots.push(root);
  const descriptor = providerId === 'claude' ? claudeSessionBundleDescriptor : codexSessionBundleDescriptor;
  const home = resolveAgentHome({ providerId, injectionMode: descriptor.injectionMode, configRoot: descriptor.configRoot,
    guguHome: join(root, 'gugu'), osHomeDir: join(root, 'user'), sourceEnv: {} })!;
  const put = async (base: string, path: string, content: string) => {
    await mkdir(dirname(join(base, path)), { recursive: true });
    await writeFile(join(base, path), content);
  };
  const read = (path: string) => readFile(join(home.configRoot, path), 'utf8');
  const states = async () => Object.fromEntries((await diffAgentHome(home)).entries.map(({ path, state }) => [path, state]));
  return { home, read, states, source: (path: string, content: string) => put(home.userConfigRoot, path, content),
    managed: (path: string, content: string) => put(home.configRoot, path, content) };
}

describe('plugins are imported as ordinary files', () => {
  it('brings Claude plugins with their registries pointing at Gugu, and only the listing of a marketplace', async () => {
    const { home, read, source, states } = await fixture('claude');
    const installPath = join(home.userConfigRoot, 'plugins/cache/market/tool/1.0.0');
    await source('plugins/installed_plugins.json', JSON.stringify({ plugins: { 'tool@market': [{ installPath, version: '1.0.0' }] } }));
    await source('plugins/cache/market/tool/1.0.0/commands/run.md', 'run');
    await source('plugins/marketplaces/market/.claude-plugin/marketplace.json', '{"name":"market"}');
    await source('plugins/marketplaces/market/tool/commands/run.md', 'run');
    await source('plugins/marketplaces/market/.git/HEAD', 'ref');

    await importAgentHome(home, { groups: new Set(['agents']) });

    expect(JSON.parse(await read('plugins/installed_plugins.json')).plugins['tool@market'][0].installPath)
      .toBe(join(home.configRoot, 'plugins/cache/market/tool/1.0.0'));
    expect(await read('plugins/cache/market/tool/1.0.0/commands/run.md')).toBe('run');
    expect(await read('plugins/marketplaces/market/.claude-plugin/marketplace.json')).toBe('{"name":"market"}');
    await expect(read('plugins/marketplaces/market/tool/commands/run.md')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(read('plugins/marketplaces/market/.git/HEAD')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(Object.values(await states()).every((state) => state === 'unchanged')).toBe(true);
  });

  it('leaves behind the files that name the processes using a plugin', async () => {
    const { home, read, source } = await fixture('claude');
    await source('plugins/cache/market/tool/1.0.0/commands/run.md', 'run');
    await source('plugins/cache/market/tool/1.0.0/.in_use/4242', '{"pid":4242}');

    await importAgentHome(home, { groups: new Set(['agents']) });

    expect(await read('plugins/cache/market/tool/1.0.0/commands/run.md')).toBe('run');
    await expect(read('plugins/cache/market/tool/1.0.0/.in_use/4242')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('reports no failure for the registries inside a plugins folder that is a link', async () => {
    const { home, source } = await fixture('claude');
    await source('kept/installed_plugins.json', '{}');
    await source('kept/known_marketplaces.json', '{}');
    await symlink(join(home.userConfigRoot, 'kept'), join(home.userConfigRoot, 'plugins'), 'dir');

    await importAgentHome(home, { groups: new Set(['agents']) });

    expect((await diffAgentHome(home)).issues).toEqual([]);
  });

  it('follows a terminal change to a marketplace registry that both sides refreshed since', async () => {
    const { home, source, managed, states } = await fixture('claude');
    const registry = (base: string, lastUpdated: string, names: string[]) => JSON.stringify(Object.fromEntries(names.map((name) =>
      [name, { installLocation: join(base, 'plugins/marketplaces', name), lastUpdated }])));
    const path = 'plugins/known_marketplaces.json';
    await source(path, registry(home.userConfigRoot, '2026-01-01', ['one']));
    await importAgentHome(home, { groups: new Set(['agents']) });

    await managed(path, registry(home.configRoot, '2026-02-02', ['one']));
    await source(path, registry(home.userConfigRoot, '2026-03-03', ['one']));
    expect((await states())[path]).toBe('unchanged');

    await source(path, registry(home.userConfigRoot, '2026-04-04', ['one', 'two']));
    expect((await states())[path]).toBe('userChanged');
  });

  it('brings the plugins Codex installed along with its skills', async () => {
    const { home, read, source } = await fixture('codex');
    await source('plugins/cache/market/tool/1.0.0/skills/run/SKILL.md', 'run');

    await importAgentHome(home, { groups: new Set(['skills']) });

    expect(await read('plugins/cache/market/tool/1.0.0/skills/run/SKILL.md')).toBe('run');
  });
});
