import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  expect(argsAppend).toEqual(['--settings', artifacts[0]?.path]);
  const settings = JSON.parse(artifacts[0]!.content);
  expect(settings.env.CODEBUDDY_CONTEXT_WINDOW).toBe('300000');
  expect(Number(settings.env.CODEBUDDY_AUTOCOMPACT_PCT_OVERRIDE)).toBeCloseTo(50, 3);
});

it("keeps every DeepSeek Harness session out of the person's own dsh stores", () => {
  const input = bundle();
  const { artifacts } = pluginRegistry.get('dsh')!.behavior.sessionBundle!
    .materialize({ surface: 'acp', lifecycle: 'fresh', cwd: CWD }, input);
  const rows = JSON.parse(artifacts!.find((artifact) => artifact.path.endsWith('gugu-session-patch.yml'))!.content);
  const managed = join(CWD, 'gugu-home', 'agent-homes', 'dsh');
  expect(rows).toEqual(expect.arrayContaining([
    { id: 'session-persistence-jsonl', config: { root: join(managed, 'sessions') } },
    { id: 'storage-json', config: { root: join(managed, 'storages') } },
  ]));
});

it('resumes a DeepSeek Harness session started before its stores moved by copying it into Gugu\'s stores once', () => {
  const input = bundle();
  const person = join(CWD, 'person-dsh');
  process.env.DSH_HOME = person;
  const project = join(person, 'sessions', '--work--', 'earlier-1');
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, 'session.v4.jsonl.zstd'), 'transcript');
  writeFileSync(join(project, 'session.lock'), '');
  mkdirSync(join(person, 'storages', 'session_projcache', 'sessions'), { recursive: true });
  writeFileSync(join(person, 'storages', 'session_projcache', 'sessions', 'earlier-1.json'), '{"row":1}');
  const adapter = pluginRegistry.get('dsh')!.behavior.sessionBundle!;
  adapter.materialize({ surface: 'acp', lifecycle: 'resume', cwd: CWD, providerSessionId: 'earlier-1' }, input);
  const gugu = join(CWD, 'gugu-home', 'agent-homes', 'dsh');
  expect(readFileSync(join(gugu, 'sessions', '--work--', 'earlier-1', 'session.v4.jsonl.zstd'), 'utf8')).toBe('transcript');
  expect(existsSync(join(gugu, 'sessions', '--work--', 'earlier-1', 'session.lock'))).toBe(false);
  expect(readFileSync(join(gugu, 'storages', 'session_projcache', 'sessions', 'earlier-1.json'), 'utf8')).toBe('{"row":1}');
  expect(existsSync(join(project, 'session.v4.jsonl.zstd'))).toBe(true); // the person's copy stays
  // Gugu's copy is the live one from now on: a second resume does not overwrite it.
  writeFileSync(join(gugu, 'sessions', '--work--', 'earlier-1', 'session.v4.jsonl.zstd'), 'continued');
  adapter.materialize({ surface: 'acp', lifecycle: 'resume', cwd: CWD, providerSessionId: 'earlier-1' }, input);
  expect(readFileSync(join(gugu, 'sessions', '--work--', 'earlier-1', 'session.v4.jsonl.zstd'), 'utf8')).toBe('continued');
  delete process.env.DSH_HOME;
});
