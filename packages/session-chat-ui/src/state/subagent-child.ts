import type { ChatItem, SyntheticItem } from '@session-chat/model';

/**
 * 这一条是某个子智能体自己跑的调用吗 —— 是的话 ❌ 不进主消息列表。
 *
 * owner 2026-09-05:「子调用我不应该在主消息列表看到,应该在子智能体那里看到才对」。
 * 它归那个子智能体,读者在「输出/来源」面板它自己那张卡上看(悬浮出时间线)。
 *
 * 判据就是 `parentToolCallId` 本身:解码器给每条调用写死 null,**只有** claude 那侧的
 * `_meta.claudeCode.parentToolUseId` 会把它填上,而那个字段的语义只有一个 ——
 * 「这条调用是某个子智能体跑的」。⇒ 非空即子调用,不必再另外认爹。
 *
 * ⚠️ 必须在渲染这一层拦,不能只靠「挂到爹下面就不单独成行」:后台派出去的子智能体
 * **跨轮**才回来,拼树是按「同一轮里找爹」的,跨轮找不着就掉回顶层平铺 —— owner 截图里
 * 那一整面「获取 / 工具」的墙就是这么来的。
 *
 * ⚠️ **凡是按这条藏起来的,计数里也不能有**(见下面 `visibleProcess`)。少了这一条,
 * 折叠头会报一个「17 步」而底下只画得出 6 行,甚至报「18 步」而一行都没有 ——
 * owner 2026-09-06 原话:「没有步骤的步骤」。
 */
export function isSubagentChild(item: ChatItem | SyntheticItem): boolean {
  return 'parentToolCallId' in item && Boolean(item.parentToolCallId);
}
