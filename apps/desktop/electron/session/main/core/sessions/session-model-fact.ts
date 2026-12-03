import { customModelRefFromOption, runtimeModelId } from '@gugu/session-core/models/custom-model';
// @@@4616 快照里那格「这条会话跑在哪个模型上」的事实 —— 与「去哪读那条决策」分开的一小块。
//
// 单独成模块只为一件事:**让它可判据**。它的合同里有一条是「平台模型必须报出两个**不同**的
// 字符串」,而那条断言在 e2e 那侧的变异下跑不到(主断言先红)。放在 `session-orchestration.ts`
// 里就只能连整张 Electron 依赖图一起 import —— 单测当场死在 `safeStorage` 上。
// ⇒ 这里只依赖那份零 import 的 id 编码,几毫秒就能把合同的四种取值全判一遍。

import { platformOptionId } from '@shared/platform-model-id';
import { platformModelIdFromNativeOption } from '@gugu/session-core/acp/platform-model-address';

/**
 * 这条会话跑在哪个模型上 —— 以及那句话是**谁**说的。两条来源，不是一条：咕咕平台模型记在
 * per-session 的平台决策里（`platform-model-selection`），harness 自家的模型记在 `sessions.model`。
 * 一条平台会话的 `sessions.model` 是空的，所以只读后者会把它报成「没钉模型」。
 *
 * ACP 的当前选择由运行时摘要写进会话记录；它是启动和中途换模型的事实，不从 CLI 默认配置猜。
 * 没有运行时读数的会话仍按已记录的选择报告；自定义连接保留它自己的模型与可复用地址。
 */
export type SessionModel = {
  /**
   * - `gugu`    跑在咕咕平台上，`id` 就是它用的模型；网关签不出这个模型时会话响亮起不来。
   * - `harness` 明确用 harness 自己的账号：`id` 优先取已记录的运行时读数，尚未报过才是启动选择。
   * - `unset`   旧运行时没有报告计费来源，且会话没有来源选择，来源保持未知。
   */
  source: 'gugu' | 'harness' | 'unset';
  /**
   * 模型**本身**的 id —— 平台模型就是 `billing.platform_models.id`(裸的,与计费行对得上),
   * harness 模型就是它的原生 id。#4366 的合同:「`id` 就是它用的模型」。
   */
  id: string | null;
  /**
   * **往返闭合** —— 把这条会话的模型原样传回 `session_spawn` 的 `model` 时该用的取值。
   *
   * ⚠️ 它和 `id` 对平台模型**不是同一个字符串**,而这正是它存在的理由:`id` 是裸的
   * (计费身份),`session_spawn` 的取值空间是 `session_list_models` 那套带 `platform:` 前缀的
   * (两组模型共用一个命名空间,前缀是唯一分界)。少了这一格,读快照的一方只能拿 `id` 去传,
   * 落进 harness 分支 ⇒ 明确 BYOK + 一个不存在的 harness 模型,而 claude 对伪造 id 原样透传
   * 不报错 ⇒ **静默错模型**。
   *
   * ⇒ 判据:**工具吐出来的 id,必须能被自己的 API 原样吃回去。** `source: 'unset'` 时缺席 ——
   * 那条会话本来就没做过这个决定,编一个「该传什么」等于说一件没观察到的事。
   */
  spawn_model_id?: string;
};

/** The selected model and the credential route reported by the same runtime. */
export type ReportedSessionModel = { modelId: string; source?: 'harness' | 'gugu' };

/** 三态决策 + harness 自家那格模型 → 快照事实。纯函数,不碰数据库。 */
export function sessionModelFromDecision(
  platform: { modelId: string } | null | undefined,
  harnessModel: string | null,
  reported: ReportedSessionModel | null = null,
): SessionModel {
  const reportedModel = reported?.modelId ?? null;
  if (reported?.source === 'gugu' || (reported?.source !== 'harness' && platform)) {
    const modelId = reportedModel ? platformModelIdFromNativeOption(reportedModel) ?? reportedModel : platform!.modelId;
    return {
      source: 'gugu',
      id: modelId,
      spawn_model_id: platformOptionId(modelId),
    };
  }
  // 明确选了 harness 自家模型 ⇒ 一个平台变量都不注入,会话行上那个模型就是它跑的模型
  // （harness 自家的模型记在 config 上，`conversations` 表没有 model 列）。
  if (reported?.source === 'harness' || platform === null || customModelRefFromOption(harnessModel)) {
    const custom = customModelRefFromOption(harnessModel);
    const modelId = custom ? runtimeModelId(harnessModel) ?? null : reportedModel ?? harnessModel;
    return {
      source: 'harness',
      id: modelId,
      ...(custom && harnessModel ? { spawn_model_id: harnessModel } : modelId ? { spawn_model_id: modelId } : {}),
    };
  }
  // 没有来源选择的旧会话只报告真实运行时读数；不拿启动配置猜它最终用了哪个模型或计费来源。
  return { source: 'unset', id: reportedModel };
}
