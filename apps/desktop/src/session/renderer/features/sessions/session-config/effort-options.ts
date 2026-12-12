import { customModelEfforts, customModelRefFromOption, runtimeModelId, type CustomModelConnection } from '@gugu/session-core/models/custom-model';
import { platformEffortFacts, resolveCreateEfforts, type CreateEffortsInput } from '@shared/core/agents/create-efforts';
import { platformOptionId } from '@shared/platform-model-id';
import { metadataSeparator } from '@/i18n/format'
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
  }
) {
  const { model, platformModel, platformModels, customModels, ...harness } = input;
  const custom = customModelRefFromOption(model);
  const entry = custom ? customModels?.find(connection => connection.id === custom.connectionId)
    ?.models.find(choice => choice.id === custom.modelId) : undefined;
  const customEfforts = customModelEfforts(entry, harness.effortCapability);
  if (custom && !customEfforts) return null;
  return resolveCreateEfforts({
    ...harness,
    model: harness.effortCapability?.kind === 'model-catalog' && (platformModel || custom)
      ? (platformModel ? platformOptionId(platformModel) : model) : runtimeModelId(model) ?? null,
    platformModel: customEfforts ? { reasoningEfforts: customEfforts } : platformEffortFacts(platformModel, platformModels),
  });
}

/**
 * 推理档的**规范阶梯**。档名的取值域全库就这一条有序阶梯(`none < minimal < low < medium <
 * high < xhigh < max`,models.dev 2026-08-25 全量核过:2819/2821 个带 effort 的模型都是它的
 * 子集),`ultra` 是 codex 在 max 之上自己多的一档(它同时会自动分派子任务),`persistent` 是
 * codex 0.177 给 gpt-6.3-astra 加的一档(「Keep working on long-running tasks」)。
 *
 * 键就是档位 id,值是词表里那两条 key —— 这里**只登记 id 与 key 的对应**,一个字的文案都不写。
 */
const EFFORT_LABEL_KEYS = {
  // Pi calls the zero-effort rung `off`; its meaning is the same as the product's `none` label.
  off: ['sessionSettings.effortNone', 'sessionSettings.effortNoneHint'],
  none: ['sessionSettings.effortNone', 'sessionSettings.effortNoneHint'],
  minimal: ['sessionSettings.effortMinimal', 'sessionSettings.effortMinimalHint'],
  low: ['sessionSettings.effortLow', 'sessionSettings.effortLowHint'],
  medium: ['sessionSettings.effortMedium', 'sessionSettings.effortMediumHint'],
  high: ['sessionSettings.effortHigh', 'sessionSettings.effortHighHint'],
  xhigh: ['sessionSettings.effortXhigh', 'sessionSettings.effortXhighHint'],
  max: ['sessionSettings.effortMax', 'sessionSettings.effortMaxHint'],
  ultra: ['sessionSettings.effortUltra', 'sessionSettings.effortUltraHint'],
  persistent: ['sessionSettings.effortPersistent', 'sessionSettings.effortPersistentHint'],
  ultracode: ['sessionSettings.effortUltracode', 'sessionSettings.effortUltracodeHint'],
} as const satisfies Record<string, readonly [SessionMessageLookupKey, SessionMessageLookupKey]>;

/**
 * 一组推理档 id 写成一句给人看的话(模型悬浮详情卡,#7056):「低 · 高 · 极高」。
 * 有一个阶梯外的 id 就整句不给(null):一句话里 ❌ 半中半英。
 */
export function effortNamesLine(ids: readonly string[], translate: Translate): string | null {
  if (ids.length === 0 || !ids.every((id) => Object.hasOwn(EFFORT_LABEL_KEYS, id))) return null;
  return ids.map((id) => translate(EFFORT_LABEL_KEYS[id as keyof typeof EFFORT_LABEL_KEYS][0])).join(metadataSeparator());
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
 * 认得的档(上面那张表里有的 id)一律换成词表里的词;表外的档(harness 自定义的档)保留 harness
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
export function localizeEffortOptions(options: Options | null, translate: Translate): Options | null {
  if (!options) return null;
  const localized = { ...options };
  for (const id of Object.keys(options)) {
    if (!Object.hasOwn(EFFORT_LABEL_KEYS, id)) continue;
    const [nameKey, hintKey] = EFFORT_LABEL_KEYS[id as keyof typeof EFFORT_LABEL_KEYS];
    localized[id] = {
      ...options[id],
      name: translate(nameKey),
      description: translate(hintKey),
    };
  }
  return localized;
}
