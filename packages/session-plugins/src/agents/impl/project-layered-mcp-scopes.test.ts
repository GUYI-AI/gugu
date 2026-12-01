import type { IMcpBehavior, PluginFs } from '@gugu/session-core/agents/plugins';
import { describe, expect, it } from 'vitest';
import { codexMcpAdapter } from './codex/mcp';
import { codexScopedMcpAdapter } from './codex/mcp-scopes';
import { opencodeMcpAdapter } from './opencode/mcp';
import { opencodeScopedMcpAdapter } from './opencode/mcp-scopes';

/**
 * Pins the "global layer + one same-dialect project file per directory" MCP scope reading that
 * codex and opencode both implement: project entries are merged field by field over the global
 * entry of the same name (project wins), directories without servers are left out, and the
 * scoped adapter answers `readServers` exactly like the plain global adapter.
 */
function memoryFs(files: Record<string, string>): PluginFs {
  return {
    async read(path: string) {
      return path in files ? files[path] : null;
    },
    async write(path: string, content: string) {
      files[path] = content;
    },
    async delete(path: string) {
      delete files[path];
    },
    async exists(path: string) {
      return path in files;
    },
    async list() {
      return Object.keys(files);
    },
  } as PluginFs;
}

async function readScoped(adapter: IMcpBehavior, home: PluginFs, dirs: Record<string, Record<string, string>>) {
  expect(adapter.readScopedServers).toBeTypeOf('function');
  return adapter.readScopedServers!(
    home,
    Object.entries(dirs).map(([dir, files]) => ({ dir, fs: memoryFs(files) })),
  );
}

describe('codexScopedMcpAdapter', () => {
  const home = () =>
    memoryFs({
      '.codex/config.toml': [
        '[mcp_servers.alpha]',
        'command = "node"',
        'args = ["a.mjs"]',
        '',
        '[mcp_servers.beta]',
        'command = "node"',
        'args = ["b.mjs"]',
      ].join('\n'),
    });

  it('merges each directory\'s .codex/config.toml over the user layer by name, project fields winning', async () => {
    const scoped = await readScoped(codexScopedMcpAdapter(), home(), {
      '/repo': {
        '.codex/config.toml': ['[mcp_servers.beta]', 'enabled = false', '', '[mcp_servers.gamma]', 'command = "node"', 'args = ["g.mjs"]'].join('\n'),
      },
      '/bare': {},
      '/other': { 'codex.toml': '[mcp_servers.alpha]\nenabled = false' },
    });
    expect(scoped).toEqual([
      {
        kind: 'project',
        dir: '/repo',
        servers: [
          { name: 'beta', command: 'node', args: ['b.mjs'], enabled: false },
          { name: 'gamma', command: 'node', args: ['g.mjs'] },
        ],
      },
    ]);
    expect(Object.keys(scoped[0]!)).toEqual(['kind', 'dir', 'servers']);
    expect(Object.keys(scoped[0]!.servers[0]!)).toEqual(['name', 'command', 'args', 'enabled']);
  });

  it('answers readServers exactly like the plain user adapter', async () => {
    expect(await codexScopedMcpAdapter().readServers(home())).toEqual(await codexMcpAdapter().readServers(home()));
  });
});

describe('opencodeScopedMcpAdapter', () => {
  const home = () =>
    memoryFs({
      '.config/opencode/opencode.json': JSON.stringify({
        mcp: {
          alpha: { type: 'local', command: ['node', 'a.mjs'] },
          beta: { type: 'local', command: ['node', 'b.mjs'] },
        },
      }),
    });

  it('merges opencode.json and opencode.jsonc of each directory over the global layer by name', async () => {
    const scoped = await readScoped(opencodeScopedMcpAdapter(), home(), {
      '/repo': {
        'opencode.json': JSON.stringify({
          mcp: {
            beta: { enabled: false },
            gamma: { type: 'local', command: ['node', 'g.mjs'], enabled: true },
          },
        }),
      },
      '/bare': {},
      '/jsonc': { 'opencode.jsonc': '{\n  // project override\n  "mcp": { "alpha": { "enabled": false } }\n}\n' },
    });
    expect(scoped).toEqual([
      {
        kind: 'project',
        dir: '/repo',
        servers: [
          { name: 'beta', command: 'node', args: ['b.mjs'], enabled: false },
          { name: 'gamma', command: 'node', args: ['g.mjs'], enabled: true },
        ],
      },
      {
        kind: 'project',
        dir: '/jsonc',
        servers: [{ name: 'alpha', command: 'node', args: ['a.mjs'], enabled: false }],
      },
    ]);
    expect(Object.keys(scoped[0]!.servers[0]!)).toEqual(['name', 'command', 'args', 'enabled']);
  });

  it('answers readServers exactly like the plain global adapter', async () => {
    expect(await opencodeScopedMcpAdapter().readServers(home())).toEqual(await opencodeMcpAdapter().readServers(home()));
  });
});
