import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { importAgentHome, resolveAgentHome } from '@gugu/session-core/agents/plugins/helpers';
import { antigravitySessionBundleDescriptor } from './antigravity/session-bundle';
import { claudeSessionBundleDescriptor } from './claude/session-bundle';
import { codexSessionBundleDescriptor } from './codex/session-bundle';
import { kimiSessionBundleDescriptor } from './kimi/session-bundle';
import { qwenSessionBundleDescriptor } from './qwen/session-bundle';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

// An installed plugin is files under the harness's root; the enablement in its settings loads nothing without them.
it.each([
  { providerId: 'codex', descriptor: codexSessionBundleDescriptor, files: [
    'plugins/cache/market/tool/1.0.0/.codex-plugin/plugin.json', 'plugins/cache/market/tool/1.0.0/skills/use/SKILL.md', 'plugins/data/tool-market/state.json',
  ], left: ['plugins/.marketplace-plugin-source-staging/partial', '.tmp/marketplaces/market/marketplace.json'] },
  { providerId: 'claude', descriptor: claudeSessionBundleDescriptor, files: [
    'plugins/installed_plugins.json', 'plugins/cache/market/tool/1.0.0/skills/use/SKILL.md', 'plugins/marketplaces/market/.claude-plugin/marketplace.json',
  ], left: ['cache/changelog.md'] },
  { providerId: 'kimi', descriptor: kimiSessionBundleDescriptor, files: ['plugins/tool/plugin.json'], left: ['cache/index'] },
  { providerId: 'qwen', descriptor: qwenSessionBundleDescriptor, files: ['extensions/tool/qwen-extension.json', 'extension-store/state.json'], left: ['tmp/index'] },
  { providerId: 'antigravity', descriptor: antigravitySessionBundleDescriptor, files: ['config/plugins/tool/plugin.json', 'config/import_manifest.json'], left: ['antigravity-cli/log/cli.log'] },
])('brings $providerId plugins with the plugins group', async ({ providerId, descriptor, files, left }) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-home-plugins-'));
  roots.push(root);
  const home = resolveAgentHome({ providerId, injectionMode: descriptor.injectionMode, configRoot: descriptor.configRoot,
    guguHome: join(root, 'gugu'), osHomeDir: join(root, 'user'), sourceEnv: {} })!;
  for (const path of [...files, ...left]) {
    await mkdir(dirname(join(home.userConfigRoot, path)), { recursive: true });
    await writeFile(join(home.userConfigRoot, path), '{}');
  }
  const { marker, issues } = await importAgentHome(home, { groups: new Set(['plugins']) });
  expect(issues).toEqual([]);
  expect(Object.keys(marker.files).sort()).toEqual([...files].sort());
  for (const path of files) expect(await readFile(join(home.configRoot, path), 'utf8')).toBe('{}');
});
