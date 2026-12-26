import { customModelEffortCapability, customModelEfforts, customModelRefFromOption, customModelSentEffort, customModelServedEntry, runtimeModelId, type CustomModelConnection, type CustomModelRef } from '@gugu/session-core/models/custom-model';
import { platformEffortFacts, resolveCreateEfforts, type CreateEffortsInput } from '@shared/core/agents/create-efforts';
import { platformOptionId } from '@shared/platform-model-id';
import { metadataSeparator } from '@/i18n/format'
import { EFFORT_LABEL_KEYS, isKnownEffort } from '@gugu/session-core/models/effort-labels';
import type { ComposerEffortOption } from '@gugu/session-ui/react/components';
import type { SessionMessageValues } from '@renderer/localization/locale-store';
import type { SessionMessageLookupKey } from '@renderer/localization/messages';

type Translate = (key: SessionMessageLookupKey, values?: SessionMessageValues) => string;

type Options = Record<string, ComposerEffortOption>;

// resolveEffortCatalog 搬去了 shared(主进程为手机端算推理档时要同一份);这里只保旧 import 路径。
export { effortSourceFor, platformEffortFacts, resolveEffortCatalog } from '@shared/core/agents/create-efforts';

/** Resolve the levels a destination model accepts using the same catalog as task creation. */
export function resolveComposerTargetEfforts(
  input: Omit<CreateEffortsInput, 'model' | 'platformModel'> & {
    model: string | null;
    platformModel: string | null;
    platformModels: Parameters<typeof platformEffortFacts>[1];
    customModels?: readonly CustomModelConnection[];
    /** The engine the levels are for: how it reaches a custom connection decides what that connection's model has. */
    agent: Parameters<typeof customModelServedEntry>[2];
  }
) {
  const { model, platformModel, platformModels, customModels, agent, ...harness } = input;
  const custom = customModelRefFromOption(model);
  const connection = custom ? customModels?.find(({ id }) => id === custom.connectionId) : undefined;
  const entry = customModelServedEntry(connection?.models.find(({ id }) => id === custom?.modelId), connection, agent);
  const customEfforts = customModelEfforts(entry, harness.effortCapability);
  if (custom && !customEfforts) return null;
  return resolveCreateEfforts({
    ...harness,
    effortCapability: customModelEffortCapability(harness.effortCapability, customEfforts),
    model: harness.effortCapability?.kind === 'model-catalog' && (platformModel || custom)
      ? (platformModel ? platformOptionId(platformModel) : model) : runtimeModelId(model) ?? null,
    platformModel: customEfforts ? { reasoningEfforts: customEfforts } : platformEffortFacts(platformModel, platformModels),
  });
}

/**
 * 一组推理档 id 写成一句给人看的话(模型悬浮详情卡,#7056):「低 · 高 · 极高」。
 * 有一个阶梯外的 id 就整句不给(null):一句话里 ❌ 半中半英。
 */
export function effortNamesLine(ids: readonly string[], translate: Translate): string | null {
  if (ids.length === 0 || !ids.every(isKnownEffort)) return null;
  return ids.map((id) => translate(EFFORT_LABEL_KEYS[id][0])).join(metadataSeparator());
}

/**
 * 推理档下拉的档名换成词表里的词。
 *
 * **为什么需要这一步**:档名有两个来源,两个都不是产品文案 ——
 * ① 插件声明的 `effortOptions`(`packages/session-plugins/.../impl/<agent>/index.ts`)是**硬编码中文**;
 * ② 活会话 ACP 自报的 `configOptions` 里那个 `name` 是 harness 的词(通常是英文)。
 * 界面此前原样摆出来,于是英文壳下「Reasoning effort」的取值是「极高」「最高」,
 * 中文壳下换个 harness 又变回英文 —— **界面语言由数据来源决定**,那不是本地化。
 *
 * 认得的档(`EFFORT_LABEL_KEYS` 里有的 id)一律换成词表里的词;表外的档(harness 自定义的档)保留 harness
 * 自己报的名字。桌面和手机同一条规则。
 *
 * ⚠️ 桌面此前是「全换或全不换」:有一个表外 id 就整份原样交出。可「原样」并不是 harness 的词 ——
 * `harnessCatalogToEfforts` 已经把认得的档换成了插件那份硬编码中文,于是 codex 给 gpt-6.3-astra
 * 多报一档 `persistent`,英文界面整份推理档就变回「低 / 中 / 高 / 极高 / 最高 / 超量」加一个
 * `persistent`(生产反馈 2026-12-13)。
 *
 * ❌ 不改插件那份 `effortOptions`:那张表的职责是**这家引擎有哪几档**(每一档都得送得到进程),
 * 不是文案表。id 留在那儿,词归词表。
 */
export function localizeEffortOptions(options: Options | null, translate: Translate, providerId?: string | null): Options | null {
  if (!options) return null;
  const localized = { ...options };
  for (const id of Object.keys(options)) {
    if (!isKnownEffort(id)) continue;
    const [nameKey, hintKey] = EFFORT_LABEL_KEYS[id];
    localized[id] = {
      ...options[id],
      name: translate(nameKey),
      description: translate(id === 'ultra' && providerId === 'hermes' ? 'sessionSettings.effortHermesUltraHint' : hintKey),
    };
  }
  return localized;
}

/**
 * A custom model's recorded level as a chat that is not running shows it: the one its start will send
 * (`customModelSentEffort`, the rule the launch uses), which is another one when the model cannot be given this.
 */
export function shownCustomEffort(input: {
  customModels: readonly CustomModelConnection[] | undefined;
  ref: CustomModelRef;
  agent: Parameters<typeof customModelServedEntry>[2];
  effortCapability: Parameters<typeof customModelSentEffort>[1];
  recorded: string;
}): string | undefined {
  const connection = input.customModels?.find(({ id }) => id === input.ref.connectionId);
  const entry = customModelServedEntry(connection?.models.find(({ id }) => id === input.ref.modelId), connection, input.agent);
  return customModelSentEffort(entry, input.effortCapability, input.recorded) ?? undefined;
}

/** The terminal chat's level: a custom model's as its launch sends it, else the recorded one where the model lists it. */
export function shownTerminalEffort(input: {
  optionId: string | null | undefined;
  recorded: string | null;
  options: Record<string, unknown> | null | undefined;
  customModels: readonly CustomModelConnection[] | undefined;
  providerId: string;
  capabilities: (NonNullable<Parameters<typeof customModelServedEntry>[2]>['capabilities'] & { effort: Parameters<typeof customModelSentEffort>[1] }) | null | undefined;
}): string | undefined {
  const { recorded, capabilities, providerId } = input;
  if (!recorded) return undefined;
  const ref = customModelRefFromOption(input.optionId);
  if (!ref) return input.options?.[recorded] ? recorded : undefined;
  return shownCustomEffort({ customModels: input.customModels, ref, recorded, effortCapability: capabilities?.effort,
    agent: capabilities ? { id: providerId, capabilities } : undefined });
}
