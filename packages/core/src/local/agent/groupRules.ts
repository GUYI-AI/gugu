/**
 * 群规(chats.group_prompt)此刻的原文,给 agent 主动去读(`message_rules`)用。
 *
 * 送达不在这里:agent 入群、群规改了时,后端往它的收件箱写一条 group-rules 系统通知
 * (gugu-supabase 20261202090000_group_rules_notice),读者把它挂到会话上随下一轮进去
 * (agentInboxReader 的 `deferToAgentSession`)。GUYI-AI/gugu-dev#1992。
 */

// ── 群规现取 ────────────────────────────────────────────────────────────────────
export interface ChatFactsRow {
  kind: string | null
  source_chat_id: string | null
  group_prompt: string | null
}

/**
 * 一条线此刻生效的群规:话题自己没立规矩时沿用来源群的(与 hide_history 跟着来源线走同一个道理)。
 * 读的是 chat.chat_facts(按 agent 身份判可见),群规每次现读,❌ 不缓存(群主随时能改)。
 */
export async function effectiveGroupRules(
  chatId: string,
  readFacts: (chatId: string) => Promise<ChatFactsRow | null>,
): Promise<string> {
  const facts = await readFacts(chatId)
  const own = typeof facts?.group_prompt === 'string' ? facts.group_prompt : ''
  if (own.trim()) return own
  if (facts?.kind === 'topic' && facts.source_chat_id) {
    const source = await readFacts(facts.source_chat_id)
    const inherited = typeof source?.group_prompt === 'string' ? source.group_prompt : ''
    if (inherited.trim()) return inherited
  }
  return ''
}
