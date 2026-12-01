import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HarnessSessionSurface, SessionCapabilityBundle } from '@gugu/session-core/agents/plugins';
import { afterAll, describe, expect, it } from 'vitest';
import {
  CLAUDE_GUGU_CAPABILITY_PACKAGE,
  CODEX_GUGU_CAPABILITY_PACKAGE,
  OPENCODE_GUGU_CAPABILITY_PACKAGE,
  PI_GUGU_CAPABILITY_PACKAGE,
  pluginRegistry,
} from '../registry';

/**
 * Pins the child-process env that each session materializer derives from `bundle.env`:
 *  - keys whose value is `undefined` never reach the child (`DROP_PROBE`), defined ones do (`KEEP_PROBE`);
 *  - on the legs marked `true`, the env var that carries an HTTP MCP server's Authorization is removed
 *    (the header travels another way); on the legs marked `false` it is left in place today.
 * `null` = this provider handles that var with its own logic; not asserted here.
 */
const CWD = mkdtempSync(join(tmpdir(), 'gugu-session-env-pin-'));
afterAll(() => rmSync(CWD, { recursive: true, force: true }));

const AUTH_ENV = 'GUGU_SESSION_MCP_AUTH_GUGU';

const LEGS: readonly (readonly [providerId: string, surface: HarnessSessionSurface, authStripped: boolean | null])[] = [
  ['auggie', 'acp', true],
  ['auggie', 'tui', false],
  ['codebuddy', 'acp', true],
  ['codebuddy', 'tui', false],
  ['commandcode', 'tui', false],
  ['continue', 'tui', true],
  ['dsh', 'acp', true],
  ['gemini', 'acp', true],
  ['grok', 'acp', true],
  ['grok', 'tui', false],
  ['kiro', 'acp', true],
  ['pi', 'acp', null],
  ['pi', 'tui', null],
  ['qoder', 'acp', true],
  ['qoder', 'tui', true],
  ['qwen', 'acp', null],
  ['qwen', 'tui', null],
  ['zcode', 'acp', true],
];

function bundle(): SessionCapabilityBundle {
  return {
    mcpServers: [
      {
        name: 'gugu',
        url: 'http://127.0.0.1:44100/session-env-pin',
        authorizationEnv: AUTH_ENV,
        owner: 'gugu',
      },
    ],
    env: {
      GUGU_HOME: join(CWD, 'gugu-home'),
      HOME: join(CWD, 'home'),
      CODEX_HOME: join(CWD, 'home', '.codex'),
      [AUTH_ENV]: 'Bearer session-env-pin',
      KEEP_PROBE: 'kept',
      DROP_PROBE: undefined,
    },
    model: null,
    autonomy: null,
    promptBlocks: {},
    packages: [
      CLAUDE_GUGU_CAPABILITY_PACKAGE,
      CODEX_GUGU_CAPABILITY_PACKAGE,
      OPENCODE_GUGU_CAPABILITY_PACKAGE,
      PI_GUGU_CAPABILITY_PACKAGE,
    ],
  } as SessionCapabilityBundle;
}

describe('session materializer child env', () => {
  it.each(LEGS)('%s @%s', (providerId, surface, authStripped) => {
    const provider = pluginRegistry.get(providerId);
    expect(provider, providerId).toBeDefined();
    expect(provider!.capabilities.sessionBundle.surfaces, `${providerId} declares ${surface}`).toContain(surface);
    const behavior = provider!.behavior.sessionBundle;
    expect(behavior?.materialize, `${providerId} materializer`).toBeTypeOf('function');

    const { env } = behavior!.materialize({ surface, lifecycle: 'fresh', cwd: CWD }, bundle());

    expect(Object.hasOwn(env, 'DROP_PROBE')).toBe(false);
    expect(Object.values(env).every((value) => typeof value === 'string')).toBe(true);
    expect(env.KEEP_PROBE).toBe('kept');
    if (authStripped !== null) expect(Object.hasOwn(env, AUTH_ENV)).toBe(!authStripped);
  });
});
