import { join } from 'node:path';
import type { SessionCapabilityBundle } from '@gugu/session-core/agents/plugins';
import { describe, expect, it } from 'vitest';
import { claudeAcpPlatformSessionMeta, platformModel } from './platform-model';
import { CLAUDE_GUGU_CAPABILITY_PACKAGE, claudeSessionBundleDescriptor, materializeClaudeSessionBundle } from './session-bundle';

const home = join('fixtures', 'gugu-home');

function bundle(overrides: Partial<SessionCapabilityBundle> = {}): SessionCapabilityBundle {
  return {
    env: { GUGU_HOME: home },
    model: null,
    autonomy: null,
    mcpServers: [],
    promptBlocks: {},
    packages: [],
    ...overrides,
  };
}

describe('Claude bundle materialization', () => {
  it('says which of Gugu\'s files a start is told to read: its plugin folder, and its settings', () => {
    const { acp, artifacts } = materializeClaudeSessionBundle({ surface: 'acp', lifecycle: 'fresh', cwd: home }, bundle({ packages: [CLAUDE_GUGU_CAPABILITY_PACKAGE] }));
    const given = (sessionMeta?: unknown) => claudeSessionBundleDescriptor.sandbox!.given({ sessionMeta });
    expect(given(acp?.meta)).toHaveLength(2);
    expect(artifacts.every(({ path }) => given(acp?.meta).some((named) => path.startsWith(named)))).toBe(true);
    expect(given(claudeAcpPlatformSessionMeta({ settingsDocumentPath: '/given/s.json', env: {} }))).toEqual(['/given/s.json']);
    expect(given()).toEqual([]);
  });

  it('appends the private prompt file after TUI plugin arguments for fresh sessions only', () => {
    const source = bundle({
      packages: [CLAUDE_GUGU_CAPABILITY_PACKAGE],
      promptBlocks: { platform: 'Explain your plan first.' },
    });
    const fresh = materializeClaudeSessionBundle({ surface: 'tui', lifecycle: 'fresh', cwd: home }, source);
    const resumed = materializeClaudeSessionBundle({ surface: 'tui', lifecycle: 'resume', cwd: home }, source);

    expect(fresh.prompt?.delivered).toEqual(['platform']);
    const promptFile = fresh.artifacts.find((file) => file.path.endsWith('.md') && file.content === fresh.prompt?.value);
    expect(promptFile).toMatchObject({ mode: 0o600 });
    expect(fresh.argsAppend).toEqual([...resumed.argsAppend, '--append-system-prompt-file', promptFile?.path]);
    expect(resumed.argsAppend.slice(0, 2)).toEqual(['--disallowedTools=AskUserQuestion', '--plugin-dir']);
    expect(resumed.prompt).toBeUndefined();
    expect(resumed.artifacts.map((file) => file.path)).not.toContain(promptFile?.path);
  });

  it('gives the reviewer a private settings artifact and keeps bridge state out of Claude options', () => {
    const source = bundle({
      env: { GUGU_HOME: home, CLAUDE_CODE_AUTO_MODE_MODEL: ' review-model ' },
      mcpDisabled: ['plugin:extension:tracker'],
      promptBlocks: { platform: 'Use the project instructions.' },
    });
    const result = materializeClaudeSessionBundle({ surface: 'acp', lifecycle: 'fresh', cwd: home }, source);

    const settings = result.artifacts.find((file) => file.path.includes('session-settings'));
    expect(settings?.mode).toBe(0o600);
    expect(settings?.content).toBe('{"env":{"CLAUDE_CODE_EFFORT_LEVEL":"","CLAUDE_CODE_AUTO_MODE_MODEL":"review-model","CLAUDE_CODE_AUTO_MODE_SERVER":"0"}}\n');
    expect(result.env.CLAUDE_AGENT_ACP_STATE_DIR).toBe(join(home, 'acp-bridges', 'claude-agent-acp-state'));
    expect(result.acp?.meta).toMatchObject({
      claudeCode: { options: {
        settings: settings?.path,
        disallowedTools: ['mcp__plugin_extension_tracker'],
        perSessionStopAffordance: true,
        promptSuggestions: false,
        env: { CLAUDE_CODE_AUTO_MODE_MODEL: 'review-model', CLAUDE_CODE_AUTO_MODE_SERVER: '0' },
      } },
    });
    expect(result.acp?.meta).not.toMatchObject({ claudeCode: { options: { env: { CLAUDE_AGENT_ACP_STATE_DIR: expect.any(String) } } } });
    expect(result.prompt?.delivered).toEqual(['platform']);
  });

  it('blanks CLAUDE_CODE_EFFORT_LEVEL in the settings layer of every session, so the picked level is the one sent', () => {
    const blank = { env: { CLAUDE_CODE_EFFORT_LEVEL: '' } };
    const chat = materializeClaudeSessionBundle({ surface: 'acp', lifecycle: 'fresh', cwd: home }, bundle());
    expect(chat.artifacts.map((file) => JSON.parse(String(file.content)))).toEqual([blank]);
    const own = { dialect: 'provider-env' as const, model: 'sonnet', providerName: 'own' };
    expect(platformModel.load(own).settingsOverride).toMatchObject(blank);
    expect(platformModel.load({ ...own, platformSettingsEnv: { ANTHROPIC_BASE_URL: 'https://relay.example' } }).settingsOverride).toMatchObject(blank);
    expect(platformModel.load({ ...own, autoReviewModel: null, platformSettingsEnv: { ANTHROPIC_BASE_URL: 'https://relay.example' } }).settingsOverride).toMatchObject(blank);
  });

  it('holds Claude to a chosen window through its auto-compact window, and to a saved point over it', () => {
    const run = (env: Record<string, string>) =>
      materializeClaudeSessionBundle({ surface: 'tui', lifecycle: 'fresh', cwd: home }, bundle({ env: { GUGU_HOME: home, ...env } })).env;

    expect(run({ GUGU_MODEL_CONTEXT_WINDOW_OVERRIDE: '300000' }).CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe('300000');
    expect(run({ GUGU_MODEL_CONTEXT_WINDOW: '300000' }).CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBeUndefined();
    expect(run({ GUGU_MODEL_CONTEXT_WINDOW: '300000', GUGU_MODEL_CONTEXT_THRESHOLD: '200000' }).CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe('200000');
    expect(run({}).CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBeUndefined();
  });

  // A tier picked in the composer arrives as `contextWindow`; the model's own window is in the switchable list.
  it.each([
    ['claude-opus-5-6', 1_000_000, 200_000, 'claude-opus-5-6[1m]'],
    ['claude-opus-5-6', 1_000_000, 600_000, 'claude-opus-5-6[1m]'],
    ['claude-opus-5-6', 1_000_000, 1_000_000, 'claude-opus-5-6[1m]'],
    ['claude-haiku-4-5', 200_000, 200_000, 'claude-haiku-4-5'],
  ])('spells %s (own window %i) with a %i tier as %s', (id, own, chosen, spelled) => {
    const model = {
      dialect: 'provider-env' as const, model: id, contextWindow: chosen,
      platformProvider: { baseUrl: 'https://relay.example/v1', apiKey: 'ticket' },
      platformModels: [{ id, displayName: id, contextWindow: own }],
      platformSettingsEnv: { ANTHROPIC_BASE_URL: 'https://relay.example' },
    };
    const loaded = platformModel.load(model);
    expect(loaded.spawnEnv?.ANTHROPIC_MODEL).toBe(spelled);
    expect(loaded.settingsOverride).toMatchObject({ modelPicker: { options: [{ model: spelled }] } });
    expect(materializeClaudeSessionBundle({ surface: 'acp', lifecycle: 'fresh', cwd: home }, bundle({ model })).env.ANTHROPIC_MODEL).toBe(spelled);
  });

  it('rejects a chat session without a host settings directory and an unsupported surface', () => {
    const source = bundle({ env: { CLAUDE_CODE_AUTO_MODE_MODEL: 'review-model' } });
    expect(() => materializeClaudeSessionBundle({ surface: 'acp', lifecycle: 'fresh', cwd: home }, source))
      .toThrow('Claude session settings require a host-owned settings directory');
    expect(() => materializeClaudeSessionBundle({ surface: 'app-server', lifecycle: 'fresh', cwd: home }, bundle()))
      .toThrow("Claude session adapter does not support surface 'app-server'");
  });
});
