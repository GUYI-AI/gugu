import type { ProviderPermissionModeMap } from '@gugu/session-core/acp/models/permissions';

/**
 * Kimi Code —— 它在 ACP `session/new` 的回包里**自报四档**，逐字：
 *   default — "Manual approvals; tools execute normally."
 *   plan    — "Read-only planning; no tool execution."
 *   auto    — "Auto-approve safe operations."
 *   yolo    — "Auto-approve everything."
 *
 * 实测 @moonshot-ai/kimi-code@0.38.0（2026-08-25，单变量对照矩阵，两个读数都双向变过）：
 *   · `default` / 不声明 → ACP 上发 1 次 `session/request_permission`
 *   · `auto` / `yolo`    → **0 次**，工具直接执行（Bash 探针同样 1 → 0）
 *   · `plan`             → 0 次且工具**被拦**，理由显式：
 *     `Plan mode is active. You may only write to the current plan file: …`
 *   · `manual` + 客户端答 reject → 工具真的没跑
 *     （`Tool "Write" was not run because the user rejected the approval request.`）
 *
 * ⚠️ **没有只读档**：`plan` 是「只出方案、连动手的意图都不许有」，不是「能看不能动」。
 *    ❌ 不为凑满四格把 plan 兼作只读 —— 那正是 @@@permission-three-modes 记的
 *    「界面上不摆不存在的档」。
 *
 * ⚠️ ❌ 别改成 argv：`--auto` / `--yolo` 在 `kimi acp` 上是**静默 no-op** ——
 *    放在 `acp` 前后都被接受、退出码 0、行为等于基线。阳性对照：同位置的
 *    `--permission-mode yolo` 会报 `error: unknown option`，说明这条路确实会拒未知 flag，
 *    所以 `--auto` 是被**吃掉**而不是被拒。
 */
/*
 * Full access is `auto`, despite the descriptions above: `yolo` still asks before dangerous commands, `auto` never asks
 * (kimi 2.10.0 `dangerous-command-ask` returns early for `auto`; its own UI calls the two "Ask When Needed" and "Never
 * Ask"). Only 0.40.x blocked dangerous commands in `auto`; 0.41.0 stopped. In `auto` kimi cannot ask the person questions.
 */
export const KIMI_PERMISSION_MODES = {
  plan: { id: 'plan' },
  edit: { id: 'default' },
  'full-access': { id: 'auto' },
} satisfies ProviderPermissionModeMap;
