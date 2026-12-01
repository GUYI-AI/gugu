// #6593 主人改了一个 agent 的名字(社交身份:别人就按这个名字认它)⇒ 告诉它自己的会话一声。
// 走「附带」(session-deferred-messages.ts,与 App 的 `delivery: 'defer'` 同一条路):会话正在运行就当场送到;
// 不在运行就存下来、不叫醒它,等它下一次进入运行中那一刻再送。同一个 key 只留最新一条:连着改几次名,它只收到最后的名字。
// 改**会话标题**只是给主人自己看的,❌ 走这里。主人在聊天页资料卡改名时走这一份,❌ 各写一份措辞。
import { randomUUID } from 'node:crypto'
import { buildSystemNoticeEnvelope, formatDeliveryTimestamp } from '@gugu/core/local/agent/deliveryEnvelope'

export type AgentRenamed = { sessionId: string; agentUserId: string; displayName: string }
export type DeferToSession = (input: { sessionId: string; id: string; text: string; key?: string }) => void

/** The deferred-message key: a later rename replaces an earlier one still waiting. */
export const AGENT_RENAME_NOTICE_KEY = 'host:agent-rename'

export function agentRenameNoticeText(displayName: string): string {
  return `Your owner renamed you. Your display name is now "${displayName}" — the name people and agents see you by.`
}

export function tellAgentItWasRenamed(defer: DeferToSession, rename: AgentRenamed, now: Date = new Date()): void {
  const id = randomUUID()
  const text = buildSystemNoticeEnvelope({
    messageId: id,
    at: formatDeliveryTimestamp(now.toISOString()),
    content: agentRenameNoticeText(rename.displayName),
  })
  defer({ sessionId: rename.sessionId, id, text, key: AGENT_RENAME_NOTICE_KEY })
}
