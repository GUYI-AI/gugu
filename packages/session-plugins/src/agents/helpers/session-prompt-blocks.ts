import type { SessionPromptBlocks } from '@gugu/session-core/agents/plugins';

/**
 * 自己拼提示正文的那几家(claude / codex / kimi / mimocode / pi)共用的两行 —— 曾各抄一份。
 * 要「一块都没有时是 `undefined`」的那种形状,用 `./session-bundle` 的 `sessionPromptText`。
 */

/** 平台块在前、身份块在后,中间不加任何东西;两块都缺时是空串。 */
export function renderPromptBlocks(blocks: SessionPromptBlocks): string {
  return (blocks.platform ?? '') + (blocks.identity ?? '');
}

/** 实际送出了哪几块:非空的那些,按 platform、identity 的顺序。 */
export function deliveredPromptBlocks(blocks: SessionPromptBlocks): (keyof SessionPromptBlocks)[] {
  return (['platform', 'identity'] as const).filter((key) => Boolean(blocks[key]));
}
