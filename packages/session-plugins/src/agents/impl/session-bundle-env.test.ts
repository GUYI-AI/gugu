import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HarnessSessionSurface, SessionCapabilityBundle } from '@gugu/session-core/agents/plugins';
import { CONTEXT_THRESHOLD_ENV, CONTEXT_WINDOW_ENV, CONTEXT_WINDOW_OVERRIDE_ENV } from '@gugu/session-core/models/context-threshold';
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

it.each([
  ['opencode', 'OPENCODE_CONFIG_CONTENT', 'buffer', 150_000],
  ['kilocode', 'KILO_CONFIG_CONTENT', 'threshold_percent', 50.00016666666667],
] as const)('delivers the saved threshold to %s and preserves the engine’s other settings', (provider, key, setting, expected) => {
  const input = bundle();
  input.env = {
    ...input.env, [key]: JSON.stringify({ compaction: { auto: false } }),
    [CONTEXT_THRESHOLD_ENV]: '150000', [CONTEXT_WINDOW_ENV]: '300000',
  };
  const { env } = pluginRegistry.get(provider)!.behavior.sessionBundle!
    .materialize({ surface: 'acp', lifecycle: 'resume', cwd: CWD }, input);
  const config = JSON.parse(env[key]!);
  expect(config.compaction.auto).toBe(false);
  expect(config.compaction[setting]).toBeCloseTo(expected, 8);
});

// A serve/attach delivery sends this with every prompt, so it must be the model the config names — whoever wrote it.
it.each([
  ['mimocode', 'MIMOCODE_CONFIG_CONTENT'],
  ['kilocode', 'KILO_CONFIG_CONTENT'],
] as const)('reports the model %s’s session config names', (provider, key) => {
  const materialize = (input: ReturnType<typeof bundle>) => pluginRegistry.get(provider)!.behavior.sessionBundle!
    .materialize({ surface: 'tui', lifecycle: 'fresh', cwd: CWD }, input);
  const written = bundle();
  written.env = { ...written.env, [key]: JSON.stringify({ model: 'gugu-platform/platform-model' }) };
  written.model = null;
  const platform = materialize(written);
  expect(JSON.parse(platform.env[key]!).model).toBe('gugu-platform/platform-model');
  expect(platform.promptModel).toBe('gugu-platform/platform-model');
  const unpicked = bundle();
  unpicked.model = null;
  expect(materialize(unpicked).promptModel).toBeUndefined();
});

it('passes a subscription model window and threshold to Codex on reopen', () => {
  const input = bundle();
  input.env = {
    ...input.env, [CONTEXT_THRESHOLD_ENV]: '150000', [CONTEXT_WINDOW_ENV]: '300000', [CONTEXT_WINDOW_OVERRIDE_ENV]: '300000',
  };
  const adapter = pluginRegistry.get('codex')!.behavior.sessionBundle!;
  const lifecycle = { lifecycle: 'resume', cwd: CWD } as const;
  expect(adapter.materialize({ ...lifecycle, surface: 'app-server' }, input).threadConfig).toMatchObject({
    model_context_window: 300_000, model_auto_compact_token_limit: 150_000,
  });
  expect(adapter.materialize({ ...lifecycle, surface: 'acp' }, input).env).toMatchObject({
    [CONTEXT_WINDOW_OVERRIDE_ENV]: '300000', [CONTEXT_THRESHOLD_ENV]: '150000',
  });
});

it('uses MiMo’s window budget, leaving other compaction options intact', () => {
  const input = bundle();
  input.env = {
    ...input.env, MIMOCODE_CONFIG_CONTENT: JSON.stringify({ compaction: { auto: false } }),
    [CONTEXT_THRESHOLD_ENV]: '150000', [CONTEXT_WINDOW_ENV]: '300000', [CONTEXT_WINDOW_OVERRIDE_ENV]: '300000',
  };
  const { env } = pluginRegistry.get('mimocode')!.behavior.sessionBundle!
    .materialize({ surface: 'acp', lifecycle: 'resume', cwd: CWD }, input);
  expect(JSON.parse(env.MIMOCODE_CONFIG_CONTENT!).compaction).toEqual({ auto: false, max_context: 300_000 });
  expect(Math.floor(Number(env.MIMOCODE_COMPACTION_TRIGGER_RATIO) * 300_000)).toBe(150_000);
});

it('gives Qwen the window and threshold in its session settings overlay', () => {
  const input = bundle();
  input.env = {
    ...input.env, [CONTEXT_THRESHOLD_ENV]: '150000', [CONTEXT_WINDOW_ENV]: '300000', [CONTEXT_WINDOW_OVERRIDE_ENV]: '300000',
  };
  const { jsonOverlays } = pluginRegistry.get('qwen')!.behavior.sessionBundle!
    .materialize({ surface: 'acp', lifecycle: 'resume', cwd: CWD }, input);
  expect(jsonOverlays?.[0]?.patch).toMatchObject({
    model: { generationConfig: { contextWindowSize: 300_000 } },
    context: { autoCompactThreshold: expect.closeTo(0.5, 5) },
  });
});

it('uses a launch-local settings file for CodeBuddy budget and compaction', () => {
  const input = bundle();
  input.env = {
    ...input.env, [CONTEXT_THRESHOLD_ENV]: '150000', [CONTEXT_WINDOW_ENV]: '300000', [CONTEXT_WINDOW_OVERRIDE_ENV]: '300000',
  };
  const { argsAppend, artifacts } = pluginRegistry.get('codebuddy')!.behavior.sessionBundle!
    .materialize({ surface: 'acp', lifecycle: 'resume', cwd: CWD }, input);
  expect(argsAppend).toEqual(['--disallowedTools=AskUserQuestion', '--settings', artifacts[0]?.path]);
  const settings = JSON.parse(artifacts[0]!.content);
  expect(settings.env.CODEBUDDY_CONTEXT_WINDOW).toBe('300000');
  expect(Number(settings.env.CODEBUDDY_AUTOCOMPACT_PCT_OVERRIDE)).toBeCloseTo(50, 3);
});

it('starts an OpenCode terminal on the recorded tier and names its status plugin, beside the person’s own plugins', () => {
  const config = (surface: 'acp' | 'tui', permissionMode: 'plan' | 'full-access') => {
    const input = bundle();
    input.env = { ...input.env, OPENCODE_CONFIG_CONTENT: JSON.stringify({ plugin: ['own-plugin'] }) };
    input.autonomy = { permissionMode };
    const { env, artifacts } = pluginRegistry.get('opencode')!.behavior.sessionBundle!
      .materialize({ surface, lifecycle: 'fresh', cwd: CWD }, input);
    return { config: JSON.parse(env.OPENCODE_CONFIG_CONTENT!), paths: (artifacts ?? []).map((artifact) => artifact.path) };
  };

  const plan = config('tui', 'plan');
  expect(plan.config).toMatchObject({ default_agent: 'plan', plugin: ['own-plugin', expect.stringMatching(/gugu-status$/)] });
  for (const name of ['package.json', 'index.js', 'tui.js']) expect(plan.paths).toContain(join(plan.config.plugin[1], name));
  expect(config('tui', 'full-access').config.permission).toBeDefined();

  const chat = config('acp', 'plan').config;
  expect(chat).not.toHaveProperty('default_agent');
  // The plan agent does not stop a shell command by itself.
  for (const { permission } of [plan.config, chat]) expect(permission).toMatchObject({ bash: 'ask' });
  expect(chat.plugin).toEqual(['own-plugin']);
});

it('asks before shell commands in OpenCode’s plan tier, as in edit', () => {
  for (const surface of ['acp', 'tui'] as const) {
    const permission = (permissionMode: 'plan' | 'edit') => {
      const { env } = pluginRegistry.get('opencode')!.behavior.sessionBundle!
        .materialize({ surface, lifecycle: 'fresh', cwd: CWD }, { ...bundle(), autonomy: { permissionMode } });
      return JSON.parse(env.OPENCODE_CONFIG_CONTENT!).permission;
    };
    expect(permission('plan')).toMatchObject({ bash: 'ask' });
    expect(permission('plan')).toEqual(permission('edit'));
  }
});

it('denies what OpenCode 1.x would ask for in a subagent, and leaves 2.x and full access alone', () => {
  const agents = (harnessVersion: string, permissionMode: 'edit' | 'full-access', surface: 'acp' | 'tui' = 'acp') => {
    const { env } = pluginRegistry.get('opencode')!.behavior.sessionBundle!
      .materialize({ surface, lifecycle: 'fresh', cwd: CWD, harnessVersion }, { ...bundle(), autonomy: { permissionMode } });
    return JSON.parse(env.OPENCODE_CONFIG_CONTENT!).agent;
  };
  expect(agents('1.19.6', 'edit')).toMatchObject({
    general: { description: expect.stringContaining('OpenCode 2.x'), permission: { bash: 'deny', read: { '*.env': 'deny' } } },
    explore: { permission: { bash: 'deny' } },
  });
  for (const other of [agents('2.4.3', 'edit'), agents('1.19.6', 'full-access'), agents('1.19.6', 'edit', 'tui')]) {
    expect(other).not.toHaveProperty('general');
    expect(other).not.toHaveProperty('explore');
  }
});

describe.each([
  ['opencode', 'OPENCODE_CONFIG_CONTENT', 'task', ['plan', 'build']],
  ['mimocode', 'MIMOCODE_CONFIG_CONTENT', 'actor', ['plan', 'build']],
  ['kilocode', 'KILO_CONFIG_CONTENT', 'task', ['code', 'debug']],
])('%s full access', (id, configEnv, subagentKey, askingModes) => {
  type Rules = Record<string, string>;
  const config = (surface: 'acp' | 'tui', permissionMode: 'plan' | 'edit' | 'full-access') => {
    const { env } = pluginRegistry.get(id)!.behavior.sessionBundle!
      .materialize({ surface, lifecycle: 'fresh', cwd: CWD }, { ...bundle(), autonomy: { permissionMode } });
    return JSON.parse(env[configEnv]!) as {
      permission: Rules | 'allow';
      agent: Record<string, { mode?: string; hidden?: boolean; permission?: Rules }>;
    };
  };

  it('is a mode of its own in every chat, and the modes it is left for ask again', () => {
    for (const tier of ['plan', 'edit', 'full-access'] as const) {
      expect(config('acp', tier).agent['full-access']).toMatchObject({ mode: 'primary', permission: { '*': 'allow' } });
    }
    const { permission, agent } = config('acp', 'full-access');
    const noQuestions: Rules = id === 'kilocode' ? { question: 'deny', suggest: 'deny' } : { question: 'deny' };
    expect(permission).toEqual(id === 'mimocode' ? 'allow' : { '*': 'allow', ...noQuestions });
    for (const mode of askingModes) {
      expect(agent[mode]!.permission).toEqual({ ...config('acp', 'edit').permission as Rules, [subagentKey]: 'deny' });
    }
  });

  it.skipIf(id === 'kilocode')('follows the launch tier in a terminal, where the agent is hidden', () => {
    expect(config('tui', 'full-access').permission).toEqual(id === 'mimocode' ? 'allow' : { '*': 'allow', question: 'deny' });
    expect(config('tui', 'edit').permission).toMatchObject({ bash: 'ask' });
    for (const tier of ['edit', 'full-access'] as const) {
      const { agent } = config('tui', tier);
      expect(Object.keys(agent)).toEqual(['full-access']);
      expect(agent['full-access']).toMatchObject({ mode: 'primary', hidden: true });
      expect(agent['full-access']).not.toHaveProperty('permission');
    }
  });
});

describe('approval tier boundaries after the plan migration', () => {
  const build = (id: string, surface: HarnessSessionSurface, permissionMode: 'read-only' | 'edit' | 'full-access') =>
    pluginRegistry.get(id)!.behavior.sessionBundle!
      .materialize({ surface, lifecycle: 'fresh', cwd: CWD }, { ...bundle(), autonomy: { permissionMode } });

  it('does not run a saved Kilo read-only session as the writable code agent', () => {
    expect(build('kilocode', 'acp', 'read-only').sessionCreatePatch).toEqual({ agent: 'ask' });
    expect(build('kilocode', 'acp', 'full-access').sessionCreatePatch).toEqual({ agent: 'full-access' });
    for (const tier of ['read-only', 'full-access'] as const) {
      const config = JSON.parse(build('kilocode', 'acp', tier).env.KILO_CONFIG_CONTENT!);
      expect(config.agent.ask.permission).toMatchObject({ edit: 'deny', notebook_edit: 'deny' });
      expect(config.agent['full-access'].permission).toMatchObject({ '*': 'allow' });
    }
  });

  it('asks before OpenCode edits on both legs, including the return from Full', () => {
    for (const surface of ['tui', 'acp'] as const) {
      const config = JSON.parse(build('opencode', surface, 'read-only').env.OPENCODE_CONFIG_CONTENT!);
      expect(config.permission).toMatchObject({ edit: 'ask', bash: 'ask' });
    }
    const full = JSON.parse(build('opencode', 'acp', 'full-access').env.OPENCODE_CONFIG_CONTENT!);
    expect(full.permission).toEqual({ '*': 'allow', question: 'deny' });
    expect(full.agent.build.permission).toMatchObject({ edit: 'ask', task: 'deny' });
  });

  it('keeps the native MiMo modes and the current Full IDs of Kimi and CodeBuddy', () => {
    const modes = (id: string) => {
      const approval = pluginRegistry.get(id)!.capabilities.autoApprove;
      return approval.kind === 'supported' ? approval.modes : undefined;
    };
    expect(modes('mimocode')).toEqual({ plan: { id: 'plan' }, edit: { id: 'build' }, 'full-access': { id: 'full-access' } });
    expect(modes('kimi')?.['full-access']?.id).toBe('auto');
    expect(modes('codebuddy')?.['full-access']?.id).toBe('fullAccess');
  });
});
