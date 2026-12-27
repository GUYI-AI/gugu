import { afterEach, expect, it } from 'vitest';
import { i18n } from '@/i18n';
import { harnessCatalogToEfforts, harnessCatalogToModelsCapability, resolveCreateEfforts, resolveInitialEffort } from '@shared/core/agents/create-efforts';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { CODEX_DECLARED_EFFORT_OPTIONS, CODEX_EFFORT_OPTIONS } from '../../../../../../../../packages/session-plugins/src/agents/impl/codex/efforts';
import { localizeEffortOptions, resolveComposerTargetEfforts } from './effort-options';

const previousLanguage = i18n.language;
afterEach(async () => { await i18n.changeLanguage(previousLanguage); });

/** What codex 0.177 reports for gpt-6.3-astra: the usual six levels plus `persistent`. */
const ASTRA_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];

function astraMenu(extra: string[] = []) {
  const efforts = harnessCatalogToEfforts({
    kind: 'ready',
    models: [{ id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra' }],
    selected: 'gpt-6.3-astra',
    efforts: [...ASTRA_LEVELS, ...extra].map((id) => ({ id, name: id })),
    selectedEffort: 'medium',
  }, CODEX_EFFORT_OPTIONS);
  const options = localizeEffortOptions(efforts?.options ?? null, translateSessionMessage);
  return Object.values(options ?? {}).map((option) => option.name);
}

it('names every codex level in English in an English shell', async () => {
  await i18n.changeLanguage('en-US');
  expect(astraMenu()).toEqual(['Low', 'Medium', 'High', 'Extra high', 'Max', 'Ultra', 'Persistent']);
});

it('names every codex level from the Chinese dictionary in a Chinese shell', async () => {
  await i18n.changeLanguage('zh-CN');
  expect(astraMenu()).toEqual(['低', '中', '高', '超高', '极致', '超量', '持续']);
});

it('keeps the known levels in the shell language when the harness adds a level of its own', async () => {
  await i18n.changeLanguage('en-US');
  expect(astraMenu(['vendor-only'])).toEqual(['Low', 'Medium', 'High', 'Extra high', 'Max', 'Ultra', 'Persistent', 'vendor-only']);
});

it.each([
  ['en-US', 'Requests the highest reasoning level supported by the selected model and provider.', 'Maximum reasoning, with automatic child agents.'],
  ['zh-CN', '请求当前模型和服务商支持的最高推理强度。', '最大推理，并自动分派子智能体。'],
])('localizes Hermes Ultra independently of Codex in %s', async (locale, hermesHint, codexHint) => {
  await i18n.changeLanguage(locale);
  const options = { ultra: { name: 'Ultra', disabled: true }, high: { name: 'High' } };
  const hermes = localizeEffortOptions(options, translateSessionMessage, 'hermes');
  const codex = localizeEffortOptions(options, translateSessionMessage, 'codex');
  expect(hermes?.ultra).toEqual({ ...codex?.ultra, description: hermesHint });
  expect(codex?.ultra.description).toBe(codexHint);
  expect(hermes?.high).toEqual(codex?.high);
  expect(options.ultra).toEqual({ name: 'Ultra', disabled: true });
});

it('projects only an advertised Persistent level and keeps the choice literal', () => {
  const model = 'future-native-model';
  const other = 'other-native-model';
  const ids = Object.keys(CODEX_EFFORT_OPTIONS);
  expect(ids).not.toContain('persistent'); // Never a general level.
  const state = {
    kind: 'ready' as const,
    models: [model, other].map(id => ({ id, name: id })),
    selected: model,
    efforts: ['medium', 'ultra', 'persistent'].map(id => ({ id, name: id })),
    selectedEffort: 'persistent',
  };
  const input = {
    state, model, platformModel: null, leg: 'acp' as const,
    effortCapability: { kind: 'selectable' as const, effortOptions: CODEX_EFFORT_OPTIONS },
    staticModelsCapability: undefined,
  };
  const unoffered = { ...state, efforts: state.efforts.filter(({ id }) => id !== 'persistent') };

  expect.soft(harnessCatalogToModelsCapability(state, ids)?.modelOptions).toEqual({
    [model]: { name: model, effortIds: ['medium', 'ultra', 'persistent'], defaultEffortId: 'persistent' },
    [other]: { name: other },
  });
  expect(resolveInitialEffort(resolveCreateEfforts(input), 'persistent')).toBe('persistent');
  expect(resolveCreateEfforts({ ...input, model: other })?.options.persistent).toBeUndefined();
  expect(harnessCatalogToModelsCapability(unoffered, ids)?.modelOptions[model])
    .toEqual({ name: model, effortIds: ['medium', 'ultra'] });
  expect(resolveCreateEfforts({ ...input, state: unoffered })?.options.persistent).toBeUndefined();
  expect(resolveCreateEfforts({ ...input, platformModel: { reasoningEfforts: ['medium', 'ultra', 'persistent'] } })?.options.persistent)
    .toBeUndefined();
});

it('offers Persistent for a custom model that checks it on Codex, over an address Codex speaks itself', () => {
  const connectionId = '3f2b8c1e-7d4a-4e5f-9a1b-2c3d4e5f6a7b';
  const codex = { kind: 'selectable' as const, effortOptions: CODEX_EFFORT_OPTIONS, declaredOnlyOptions: CODEX_DECLARED_EFFORT_OPTIONS };
  const offered = (protocol: string, persistent: boolean, effortCapability: Parameters<typeof resolveComposerTargetEfforts>[0]['effortCapability'] = codex) =>
    Object.keys(resolveComposerTargetEfforts({
      state: { kind: 'unsupported' as const }, effortCapability, staticModelsCapability: undefined, leg: 'acp' as const,
      agent: { id: 'codex', capabilities: { modelProtocols: ['openai-responses'], customModel: { convertFrom: ['openai-chat-completions'] } } },
      model: `custom:${connectionId}:relay`, platformModel: null, platformModels: [],
      customModels: [{ id: connectionId, keySaved: true, endpoints: [{ protocol, baseUrl: 'https://relay.test/v1' }],
        models: [{ id: 'relay', efforts: ['high'], persistent }] }] as never,
    })!.options);
  expect(offered('openai-responses', true)).toEqual(['high', 'persistent']);
  expect(offered('openai-responses', false)).toEqual(['high']);
  expect(offered('openai-chat-completions', true)).toEqual(['high']);
  expect(offered('openai-responses', true, { kind: 'selectable', effortOptions: CODEX_EFFORT_OPTIONS })).toEqual(['high']);
});

it('offers a verified platform mode without changing the default or carrying it to another model', () => {
  const codex = { kind: 'selectable' as const, effortOptions: CODEX_EFFORT_OPTIONS, declaredOnlyOptions: CODEX_DECLARED_EFFORT_OPTIONS };
  const create = (reasoningEfforts: string[]) => resolveCreateEfforts({
    model: null, state: { kind: 'unsupported' }, effortCapability: codex, staticModelsCapability: undefined, leg: 'acp',
    platformModel: { reasoningEfforts, defaultReasoningEffort: 'medium' },
  });
  const astra = create(['medium', 'high', 'persistent']);
  expect(Object.keys(astra!.options)).toEqual(['medium', 'high', 'persistent']);
  expect(astra?.defaultId).toBe('medium');
  expect(resolveInitialEffort(astra, 'persistent')).toBe('persistent');
  expect(resolveInitialEffort(create(['medium', 'high']), 'persistent')).toBe('medium');
});
