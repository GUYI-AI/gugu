/**
 * A platform model's model spec (gugu-cloud#259) is declared in each harness's own model config: image input where
 * `input_image` says so (any other model is declared exactly as before), Pi's `reasoning` from its levels, and Kimi's
 * per-model window.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type {
  HarnessSessionSurface,
  PlatformModelInput,
  SessionCapabilityBundle,
  SessionModelCapability,
} from '@gugu/session-core/agents/plugins';
import { PI_GUGU_CAPABILITY_PACKAGE, pluginRegistry } from '../registry';

const CWD = mkdtempSync(join(tmpdir(), 'gugu-platform-image-input-'));
afterAll(() => rmSync(CWD, { recursive: true, force: true }));

type PlatformModels = NonNullable<PlatformModelInput['platformModels']>;
const PLATFORM_MODELS: PlatformModels = [
  { id: 'glm-5.3', displayName: 'GLM 5.3', contextWindow: 200_000, reasoningEfforts: ['low', 'high', 'max'], inputImage: false },
  { id: 'glm-5.3-flash', displayName: 'GLM 5.3 Flash', contextWindow: 128_000, reasoningEfforts: ['low'], inputImage: true },
  { id: 'deepseek-v4-pro', displayName: 'DeepSeek V4 Pro', contextWindow: 1_000_000, reasoningEfforts: [] },
];

function declare(providerId: string, selected: string, platformModels: PlatformModels = PLATFORM_MODELS): SessionModelCapability {
  const input: PlatformModelInput = {
    explicitModel: selected,
    requestedEffort: undefined,
    envOverride: () => undefined,
    platformProvider: { baseUrl: 'https://relay.example/v1', apiKey: 'sk-session' },
    platformAccess: {
      relayUrl: 'https://relay.example', token: 'sk-session', contextWindow: 200_000, reasoningEfforts: ['low', 'high', 'max'],
    },
    platformModels,
    contextWindow: 200_000,
    callableRoutes: {},
    protocolEnv: () => ({}),
  };
  return pluginRegistry.get(providerId)!.behavior.sessionBundle!.platformModel!.declare(input);
}

function materialize(providerId: string, surface: HarnessSessionSurface, selected: string, platformModels?: PlatformModels) {
  const bundle = {
    mcpServers: [],
    env: { GUGU_HOME: join(CWD, 'gugu-home'), HOME: join(CWD, 'home') },
    model: declare(providerId, selected, platformModels),
    autonomy: null,
    promptBlocks: {},
    packages: [PI_GUGU_CAPABILITY_PACKAGE],
  } as unknown as SessionCapabilityBundle;
  return pluginRegistry.get(providerId)!.behavior.sessionBundle!.materialize({ surface, lifecycle: 'fresh', cwd: CWD }, bundle);
}

describe('platform model image input', () => {
  it('pi: only the image model gets `input: ["text", "image"]`', () => {
    const artifact = materialize('pi', 'acp', 'glm-5.3').artifacts.find((entry) => entry.path.endsWith('models.json'))!;
    const models = JSON.parse(artifact.content).providers['gugu-platform'].models as { id: string; input?: string[] }[];
    expect(Object.fromEntries(models.map((model) => [model.id, model.input ?? null]))).toEqual({
      'glm-5.3': null, 'glm-5.3-flash': ['text', 'image'], 'deepseek-v4-pro': null,
    });
  });

  it('pi: `reasoning` follows each model\'s model spec levels; [] means no reasoning', () => {
    const artifact = materialize('pi', 'acp', 'glm-5.3').artifacts.find((entry) => entry.path.endsWith('models.json'))!;
    const models = JSON.parse(artifact.content).providers['gugu-platform'].models as { id: string; reasoning: boolean }[];
    expect(Object.fromEntries(models.map((model) => [model.id, model.reasoning]))).toEqual({
      'glm-5.3': true, 'glm-5.3-flash': true, 'deepseek-v4-pro': false,
    });
  });

  it.each(['opencode', 'kilocode', 'mimocode'])('%s: only the image model declares image input modalities', (providerId) => {
    const configModels = (env: Record<string, string | undefined> | undefined) => {
      const content = Object.entries(env ?? {}).find(([key]) => key.endsWith('_CONFIG_CONTENT'))![1]!;
      const provider = Object.values(JSON.parse(content).provider as Record<string, { models: Record<string, { modalities?: unknown }> }>)[0];
      return Object.fromEntries(Object.entries(provider.models).map(([id, model]) => [id, model.modalities ?? null]));
    };
    const declared = { input: ['text', 'image'], output: ['text'] };
    // The process config (`platformModel.load`) lists the whole switchable set.
    const behavior = pluginRegistry.get(providerId)!.behavior.sessionBundle!.platformModel!;
    expect(configModels(behavior.load(declare(providerId, 'glm-5.3')).spawnEnv)).toEqual({
      'glm-5.3': null, 'glm-5.3-flash': declared, 'deepseek-v4-pro': null,
    });
    // The session materialization declares the selected model only.
    expect(configModels(materialize(providerId, 'acp', 'glm-5.3-flash').env)).toEqual({ 'glm-5.3-flash': declared });
    expect(configModels(materialize(providerId, 'acp', 'glm-5.3').env)).toEqual({ 'glm-5.3': null });
  });

  it('kimi: the whole switchable set is registered in config.toml; only the image model lists `image_in`', () => {
    const overlay = materialize('kimi', 'acp', 'glm-5.3').tomlOverlays!.at(-1)!;
    const models = (overlay.patch as { models: Record<string, { capabilities: string[] }> }).models;
    expect(Object.fromEntries(Object.entries(models).map(([id, model]) => [id, model.capabilities]))).toEqual({
      'glm-5.3': ['thinking', 'tool_use'],
      'glm-5.3-flash': ['thinking', 'tool_use', 'image_in'],
      'deepseek-v4-pro': ['tool_use'],
    });
  });

  it('kimi: thinking and support_efforts come from each model\'s model spec levels; [] declares no thinking', () => {
    const overlay = materialize('kimi', 'acp', 'glm-5.3').tomlOverlays!.at(-1)!;
    const models = (overlay.patch as { models: Record<string, { support_efforts?: string[] }> }).models;
    expect(Object.fromEntries(Object.entries(models).map(([id, model]) => [id, model.support_efforts ?? null]))).toEqual({
      'glm-5.3': ['low', 'high', 'max'], 'glm-5.3-flash': ['low'], 'deepseek-v4-pro': null,
    });
  });

  it('kimi: each model gets its own model spec window; a missing window fails instead of a guessed default', () => {
    const overlay = materialize('kimi', 'acp', 'glm-5.3').tomlOverlays!.at(-1)!;
    const models = (overlay.patch as { models: Record<string, { max_context_size: number }> }).models;
    expect(Object.fromEntries(Object.entries(models).map(([id, model]) => [id, model.max_context_size]))).toEqual({
      'glm-5.3': 200_000, 'glm-5.3-flash': 128_000, 'deepseek-v4-pro': 1_000_000,
    });
    const windowless = PLATFORM_MODELS.map((entry) => (entry.id === 'glm-5.3-flash' ? { ...entry, contextWindow: null } : entry));
    expect(() => materialize('kimi', 'acp', 'glm-5.3', windowless)).toThrow('Kimi platform model glm-5.3-flash has no context window');
  });

  it('qwen: the selected image model is declared on both legs; the switchable list declares each model', () => {
    const patch = (surface: HarnessSessionSurface, selected: string) =>
      materialize('qwen', surface, selected).jsonOverlays?.[0]?.patch as {
        model?: { generationConfig?: { modalities?: unknown } }
        modelProviders?: Record<string, { id: string; generationConfig?: { modalities?: unknown } }[]>
      } | undefined;
    expect(patch('acp', 'glm-5.3-flash')?.model?.generationConfig?.modalities).toEqual({ image: true });
    expect(patch('acp', 'glm-5.3')?.model?.generationConfig?.modalities).toBeUndefined();
    const tui = patch('tui', 'glm-5.3')!;
    expect(tui.model?.generationConfig?.modalities).toBeUndefined();
    const listed = Object.values(tui.modelProviders!)[0];
    expect(Object.fromEntries(listed.map((model) => [model.id, model.generationConfig?.modalities ?? null]))).toEqual({
      'glm-5.3': null, 'glm-5.3-flash': { image: true }, 'deepseek-v4-pro': null,
    });
  });
});
