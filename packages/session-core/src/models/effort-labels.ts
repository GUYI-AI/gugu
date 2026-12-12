/**
 * 推理档 id → 词表里那两条 key(档名、说明)。档名在界面上**只**从这里查:插件的 `effortOptions`
 * 是硬编码中文、ACP 报的是 harness 的词,两者都不是产品文案。
 *
 * 取值域是一条有序阶梯(`none < minimal < low < medium < high < xhigh < max`,models.dev
 * 2026-08-25 全量核过:2819/2821 个带 effort 的模型都是它的子集);`ultra` 是 codex 在 max 之上多的
 * 一档(同时自动分派子任务),`persistent` 是 codex 0.177 给 gpt-6.3-astra 加的一档
 * (「Keep working on long-running tasks」)。表外的 id 是 harness 自定义的档,保留 harness 自己的名字。
 *
 * 读者:桌面的推理档菜单(effort-options.ts)与转录里「推理档不可用」那一行(session-notice)。
 */
export const EFFORT_LABEL_KEYS = {
  // Pi calls the zero-effort rung `off`; its meaning is the same as the product's `none` label.
  off: ['sessionSettings.effortNone', 'sessionSettings.effortNoneHint'],
  none: ['sessionSettings.effortNone', 'sessionSettings.effortNoneHint'],
  // A harness that offers thinking only as a switch reports `off` / `on`: both are named, so a menu never reads 关闭 / Thinking On.
  on: ['sessionSettings.effortOn', 'sessionSettings.effortOnHint'],
  minimal: ['sessionSettings.effortMinimal', 'sessionSettings.effortMinimalHint'],
  low: ['sessionSettings.effortLow', 'sessionSettings.effortLowHint'],
  medium: ['sessionSettings.effortMedium', 'sessionSettings.effortMediumHint'],
  high: ['sessionSettings.effortHigh', 'sessionSettings.effortHighHint'],
  xhigh: ['sessionSettings.effortXhigh', 'sessionSettings.effortXhighHint'],
  max: ['sessionSettings.effortMax', 'sessionSettings.effortMaxHint'],
  ultra: ['sessionSettings.effortUltra', 'sessionSettings.effortUltraHint'],
  persistent: ['sessionSettings.effortPersistent', 'sessionSettings.effortPersistentHint'],
  ultracode: ['sessionSettings.effortUltracode', 'sessionSettings.effortUltracodeHint'],
} as const;

export type KnownEffortId = keyof typeof EFFORT_LABEL_KEYS;

export function isKnownEffort(id: string): id is KnownEffortId {
  return Object.hasOwn(EFFORT_LABEL_KEYS, id);
}

/** 档名在界面语言里怎么说;表外的 id 原样返回(harness 自定义的档,没有更好的名字)。 */
export function effortName(id: string, translate: (key: string) => string): string {
  return isKnownEffort(id) ? translate(EFFORT_LABEL_KEYS[id][0]) : id;
}
