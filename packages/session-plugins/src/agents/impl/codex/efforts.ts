import { standardEffortLabels } from '../../helpers/reasoning-effort-labels';

/**
 * codex 的推理档词表 —— 插件的 `effort.effortOptions` 与平台模型 catalog 共用这一份。
 *
 * 平台模型的档位来自网关目录(#6447),目录的取值是平台模型的模型规格(人在中台填;models.dev ❌ 来源,
 * 只是中台里的参考);交给 codex 的 `model_catalog_json` 之前必须收窄到这张表:codex 解析 `supported_reasoning_levels` 时遇到一个它不认识的档名会拒掉
 * **整份** catalog,那条会话上的每个平台模型一起起不来。
 *
 * 标签用中文与工具栏其余控件(询问/完全访问)一致;描述译自 codex 目录里该档的原文。
 * 各档标签互不重名 —— codex 自己的中文包把 xhigh 和 max 都译成「极高」,别照抄。
 */
export const CODEX_EFFORT_OPTIONS = {
  none: { name: '关闭', description: '回复时不做额外推理' },
  ...standardEffortLabels,
  max: { name: '最高', description: '最大推理深度，留给最难的问题' },
  ultra: { name: '超量', description: '最大推理，并自动分派子任务' },
} as const;

/**
 * Levels Codex offers only to a model that declares them: `persistent` is a way of working Codex runs itself (it sends
 * `reasoning.effort: "disabled"` and keeps going on long tasks, measured with 0.180.0), so it is never listed for every model.
 */
export const CODEX_DECLARED_EFFORT_OPTIONS = {
  // 0.153.0 is the first tested to send it as `reasoning.effort: "disabled"`; 0.147.0 sends the word itself, 0.136.0 does not start on it.
  persistent: { name: '持续', description: '长时间持续工作，适合长任务。', minimumCliVersion: '0.153.0' },
} as const;
