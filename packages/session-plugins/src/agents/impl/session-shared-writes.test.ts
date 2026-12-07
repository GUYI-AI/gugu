import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionCapabilityBundle, SessionMaterialization } from '@gugu/session-core/agents/plugins';
import { afterAll, expect, it, vi } from 'vitest';
import { GUGU_MCP_STDIO_RELAY_ENTRY_ENV } from './antigravity/session-bundle';
import { PLATFORM_DECLARATIONS } from '../platform-protocols';
import {
  CLAUDE_GUGU_CAPABILITY_PACKAGE,
  CODEX_GUGU_CAPABILITY_PACKAGE,
  OPENCODE_GUGU_CAPABILITY_PACKAGE,
  PI_GUGU_CAPABILITY_PACKAGE,
  pluginRegistry,
} from '../registry';

/**
 * Two sessions of one harness start at once, in one folder, under one GUGU_HOME, with their own MCP address, token and
 * model. A file both write with different content is read by whichever starts last's harness: one session runs with the
 * other's identity or model. So every file a session writes is either its own path or the same bytes for every session.
 */
const ROOT = mkdtempSync(join(tmpdir(), 'gugu-shared-writes-'));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
const CWD = join(ROOT, 'cwd');
mkdirSync(CWD, { recursive: true });
vi.stubEnv(GUGU_MCP_STDIO_RELAY_ENTRY_ENV, '/app/relay.mjs');

/** Known: its only per-session carrier (`--plugin-dir`) refuses stdio commands outside the plugin. GUYI-AI/gugu-dev#2425 */
const STILL_SHARED: Record<string, string[]> = { 'commandcode tui': ['<root>/cwd/.mcp.json'] };

function session(n: number, dialect: string | undefined): SessionCapabilityBundle {
  const auth = 'GUGU_SESSION_MCP_AUTH_GUGU';
  return {
    mcpServers: [{ name: 'gugu', url: `http://127.0.0.1:44100/mcp/slot-${n}`, authorizationEnv: auth, owner: 'gugu' }],
    env: { GUGU_HOME: join(ROOT, 'gugu-home'), HOME: join(ROOT, 'home'), [auth]: `Bearer token-${n}` },
    model: dialect ? {
      dialect,
      model: `model-${n}`,
      contextWindow: 200_000,
      platformProvider: { baseUrl: 'https://gateway.invalid/v1', apiKey: `ticket-${n}` },
      platformModels: [1, 2].map((m) => ({ id: `model-${m}`, displayName: `model ${m}`, contextWindow: 200_000 })),
    } : null,
    autonomy: null,
    promptBlocks: { identity: `session ${n}\n` },
    packages: [CLAUDE_GUGU_CAPABILITY_PACKAGE, CODEX_GUGU_CAPABILITY_PACKAGE, OPENCODE_GUGU_CAPABILITY_PACKAGE, PI_GUGU_CAPABILITY_PACKAGE],
  } as unknown as SessionCapabilityBundle;
}

function writes(m: SessionMaterialization): Map<string, string> {
  return new Map([
    ...m.artifacts.map((a) => [a.path, a.content] as const),
    ...m.configMerges.map((c) => [c.path, JSON.stringify(c.patch)] as const),
    ...(m.tomlOverlays ?? []).map((t) => [t.path, JSON.stringify(t.patch)] as const),
    ...(m.jsonOverlays ?? []).map((j) => [j.path, JSON.stringify(j.patch)] as const),
  ]);
}

const legs = pluginRegistry.getAll().flatMap((provider) => {
  const dialect = (PLATFORM_DECLARATIONS as Record<string, { dialect?: string }>)[provider.metadata.id]?.dialect;
  return provider.capabilities.sessionBundle.surfaces.flatMap((surface) =>
    [undefined, dialect].filter((d, i) => i === 0 || d).map((d) => ({ provider, surface, dialect: d })));
});

it.each(legs.map((leg) => [`${leg.provider.metadata.id} ${leg.surface}${leg.dialect ? ' + platform model' : ''}`, leg] as const))(
  '%s: no file carries one session over another',
  (_name, { provider, surface, dialect }) => {
    const materialize = provider.behavior.sessionBundle?.materialize;
    if (!materialize) return;
    const run = (n: number) => {
      try {
        return writes(materialize({ surface, lifecycle: 'fresh', cwd: CWD } as never, session(n, dialect)));
      } catch (error) {
        // A platform model whose fixture this test cannot build (its relay env comes from the protocol table).
        if (dialect && /platform relay env/.test(String(error))) return null;
        throw error;
      }
    };
    const [a, b] = [run(1), run(2)];
    if (!a || !b) return;
    const shared = [...a].filter(([path, content]) => b.has(path) && b.get(path) !== content).map(([path]) => path.replace(ROOT, '<root>'));
    expect(shared).toEqual(STILL_SHARED[`${provider.metadata.id} ${surface}`] ?? []);
  },
);
