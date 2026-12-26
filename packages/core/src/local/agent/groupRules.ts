/**
 * 群规(chats.group_prompt)此刻的原文,给 agent 主动去读(`message_rules`)用。
 */

// ── 群规现取 ────────────────────────────────────────────────────────────────────
export interface ChatFactsRow {
  kind: string | null
  source_chat_id: string | null
  group_prompt: string | null
}

/**
 * 一条线此刻生效的群规:话题自己没立规矩时沿用来源群的。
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

// ── 会话已被告知的群规 ──────────────────────────────────────────────────────────
/**
 * The rules each agent's session has been told, room by room (trimmed text; '' = no rules). The session context
 * (`sessionContextOf`) sets the whole map whenever it is read — session start, resume, compaction, Antigravity's open —
 * and a delivery that carried `<group_rules>` updates its room once admitted. While that read runs, and after it failed,
 * what the session knows of any room is unknown (`others: null`; a resumed one may hold old rules): a delivery tells the
 * room's rules, and that it has none. An agent absent here has had no session context read on this host: its session
 * start will tell it, so a delivery adds nothing.
 */
const toldRules = new Map<string, { rooms: Map<string, string>; others: '' | null }>()

/** The session context told this agent exactly these rooms' rules; every other room has none as far as it knows. */
export function recordSessionContextRules(agentUserId: string, rules: Iterable<[chatId: string, text: string]>): void {
  toldRules.set(agentUserId, { rooms: new Map([...rules].map(([chatId, text]) => [chatId, text.trim()])), others: '' })
}

/** The agent's session context is being read: until that succeeds, no room's rules count as told. */
export function recordSessionRulesUnread(agentUserId: string): void {
  toldRules.set(agentUserId, { rooms: new Map(), others: null })
}

/** Whether this agent's session should be told the room's current rules with its next delivery; null when it knows them. */
export function groupRulesToTell(agentUserId: string, chatId: string, current: string): { text: string | null } | null {
  const told = toldRules.get(agentUserId)
  if (!told) return null
  const now = current.trim()
  return now === (told.rooms.get(chatId) ?? told.others) ? null : { text: now || null }
}

/** A delivery carrying `<group_rules>` for this room was admitted to the agent's session. */
export function recordGroupRulesTold(agentUserId: string, chatId: string, text: string | null): void {
  toldRules.get(agentUserId)?.rooms.set(chatId, (text ?? '').trim())
}

/** Whether a session context was read for this agent on this host (see `toldRules`). */
export function sessionRulesKnown(agentUserId: string): boolean {
  return toldRules.has(agentUserId)
}

export function resetSessionContextRulesForTests(): void {
  toldRules.clear()
}
