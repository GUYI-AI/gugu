/**
 * 把桥折进正文里的「等级」还原回来 —— hook 说的话不是 agent 写的散文。
 *
 * # 这条通知在链路上被压扁了两次
 *
 * ① Claude 那侧本来是结构化的。`@anthropic-ai/claude-agent-sdk@0.3.197` 的
 *    `SDKInformationalMessage`：`{ type:'system', subtype:'informational', content, level }`，
 *    `level: 'info' | 'notice' | 'suggestion' | 'warning'`（文档原话：「'info' 只在
 *    transcript 模式出现；'notice' 以灰色呈现；'suggestion' 与 'warning' 更显眼」）。
 *    hook 的那一层再套一层：`<HookName> says: <行>`，**逐行**加前缀。
 * ② 到 ACP 就没地方放等级了。`@agentclientprotocol/claude-agent-acp@0.54.1` 的
 *    `acp-agent.js` 在 `case 'informational'` 里写得很直白：
 *
 *        // ACP's agent_message_chunk has no severity field, so fold the level into
 *        // the text for the more prominent levels ('info' is transcript-only noise
 *        // — leave plain).
 *        const text = message.level === 'info' ? message.content
 *          : `**${Level}:** ${message.content}`
 *
 *    然后当**普通助手消息**发出来。于是屏幕上出现一句 `**Notice:** Stop says: …`，
 *    读起来像 agent 自己写的一段加粗提示。
 *
 * ⇒ 这里读的不是「散文里出现了 Notice 这个词」，是一段**已知编码**的逆运算：同一个包、
 * 同一个钉死的版本写进去，我们照着读回来。⚠️ 升 `claude-agent-acp` 时要重核那段编码还在不在
 * —— 它一旦改了措辞，这里会静静地什么都不认（回退成原样的文本，不会假装认得）。
 *
 * # 为什么两道都要，缺一不可
 *
 * 只认 `**Warning:** ` 前缀会误伤：agent 自己完全写得出以加粗标题开头的一段话。
 * 只认 `X says: ` 也不行：那是 hook 那一层的格式，不带等级。**两道一起**才把误判压到
 * 「agent 恰好写了 `**Warning:** Foo says: …`」这种程度。代价是非 hook 的 informational
 * （斜杠命令输出之类）不被认出、照旧当正文渲染 —— 那正是保守的那一边。
 */

import { hookSpeakerOfLine, hookSpeakerOfNotice, parseHookNotice, type HookNotice } from '@gugu/session-core/acp';
import type { ChatItem } from '@session-chat/model';

// The text form is read in session-core, where the turn's reply is decided (`turn-reply.ts`); this file reads ChatItems.
export { parseHookNotice, type HookNotice, type HookNoticeLevel } from '@gugu/session-core/acp';

/** Decode only the provider's known hook envelopes; ordinary notices remain ordinary notices. */
export function processHookNotice(item: ChatItem): HookNotice | null {
  if (item.kind === 'message') return item.role === 'assistant' ? ('hookNotice' in item ? item.hookNotice : null) ?? parseHookNotice(item.text) : null;
  if (item.kind !== 'session-notice') return null;
  const speaker = hookSpeakerOfNotice(item);
  if (!speaker) return null;
  const title = item.title ?? '';
  const lines = hookSpeakerOfLine(title) === speaker
    ? item.detail === title ? [title] : [title, ...item.detail.split('\n')]
    : item.detail.split('\n');
  const prefix = `${speaker} says: `;
  return { hookName: speaker, level: 'notice', body: lines.map(line => line.startsWith(prefix) ? line.slice(prefix.length) : line).join('\n') };
}
