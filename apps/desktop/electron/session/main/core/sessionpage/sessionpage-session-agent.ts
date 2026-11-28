import { listAgents, updateAgent, type LocalAgentRecord } from '@gugu/core'
import { AGENT_OWNER_CACHE_KEY, agentOwnerUserId, agentsForOwner } from '@gugu/core/local/state/agentOwner'

/** Roster cache keys written by the host's session-page provisioning flow. */
export const SESSIONPAGE_SESSION_CACHE_KEY = 'emdash_session_id'
export const SESSIONPAGE_PROJECT_CACHE_KEY = 'emdash_project_id'
export const SESSIONPAGE_GROUP_CHAT_CACHE_KEY = 'sessionpage_group_chat_id'
/** The person's private chat with the session's agent (provisioning's `DIRECT_CHAT_CACHE_KEY`). */
export const SESSIONPAGE_DIRECT_CHAT_CACHE_KEY = 'sessionpage_direct_chat_id'
/**
 * #4277 会话不带账号:这两格让同一条会话在不同账号名下各有各的 agent。
 * - owner:这条记录的 agent 归哪个咕咕账号(缓存云端 identity.users.owner_user_id 这个既有事实;
 *   老记录没有这格,首次被打开时补上)。
 * - parked:别的账号驱动这条会话时,这条记录的绑定从 emdash_session_id 挪到这里「停放」——所有按
 *   emdash_session_id 找 agent 的读者于是只看得见当前活动的那一行;原账号回来时再挪回去。
 */
export const SESSIONPAGE_OWNER_CACHE_KEY: typeof AGENT_OWNER_CACHE_KEY = AGENT_OWNER_CACHE_KEY
export const SESSIONPAGE_PARKED_SESSION_CACHE_KEY = 'sessionpage_parked_session_id'

function cached(record: LocalAgentRecord | null, key: string): string {
  const value = record?.cache?.[key]
  return typeof value === 'string' ? value : ''
}

/** Resolve the local roster identity for a session-page conversation without importing host modules.
 *  #4277 传了 ownerUserId 就按当下账号看:活动行归别家 ⇒ 对这个账号「还没有身份」,返回 null。 */
export async function localAgentForSession(
  sessionId: string,
  env: NodeJS.ProcessEnv,
  ownerUserId?: string | null,
  includeParked = false,
): Promise<LocalAgentRecord | null> {
  const owned = agentsForOwner(await listAgents(env, { includeGuests: true }), ownerUserId, { includeArchived: true })
    .filter((agent) => agent.cache?.[SESSIONPAGE_SESSION_CACHE_KEY] === sessionId
      || (includeParked && agent.cache?.[SESSIONPAGE_PARKED_SESSION_CACHE_KEY] === sessionId))
  if (owned.length > 1) {
    throw new Error(
      `session-page identity lookup: session ${sessionId} maps to ${owned.length} canonical identities`,
    )
  }
  return owned[0] ?? null
}

/**
 * Every session-page conversation here that has an agent identity → that agent's id, `user:<uuid>`, and the person's private
 * chat with it (provisioning's `sessionpage_direct_chat_id`; null until its identity is provisioned): one roster read. The one
 * id an App names an agent by (F35), as members, presence and a tool call's `ctx.agent` do; the chat is the session's
 * conversation — what its row says (`SessionpageSessionSummary.chatId`), its tab's Apps are in and its tool calls name.
 */
export async function sessionAgents(env: NodeJS.ProcessEnv): Promise<Map<string, { agentId: string; chatId: string | null }>> {
  const agents = new Map<string, { agentId: string; chatId: string | null }>()
  for (const agent of agentsForOwner(await listAgents(env, { includeGuests: true }), null, { includeArchived: true })) {
    const sessionId = cached(agent, SESSIONPAGE_SESSION_CACHE_KEY)
    if (sessionId && agent.gugu_user_id) agents.set(sessionId, { agentId: `user:${agent.gugu_user_id}`, chatId: cached(agent, SESSIONPAGE_DIRECT_CHAT_CACHE_KEY) || null })
  }
  return agents
}

/** `sessionAgents`, the agent ids alone. */
export async function agentIdsBySession(env: NodeJS.ProcessEnv): Promise<Map<string, string>> {
  return new Map([...await sessionAgents(env)].map(([sessionId, { agentId }]) => [sessionId, agentId]))
}

/**
 * Exact canonical owner (session-life hydrate): the session's active binding names exactly this account.
 * Unknown owner is not "possibly this account" here — that wide reading stays with agentsForOwner.
 */
export async function sessionOwnedBy(sessionId: string, env: NodeJS.ProcessEnv, userId: string): Promise<boolean> {
  const active = (await listAgents(env, { includeGuests: true })).filter((agent) => cached(agent, SESSIONPAGE_SESSION_CACHE_KEY) === sessionId)
  if (active.length > 1) throw new Error(`session-page identity lookup: session ${sessionId} has ${active.length} active bindings`)
  return active.length === 1 && agentOwnerUserId(active[0]) === userId
}

/** Creation rollback: remove the binding written for a session whose row could not be written. */
export async function unbindSessionAgent(sessionId: string, env: NodeJS.ProcessEnv): Promise<void> {
  for (const agent of (await listAgents(env, { includeGuests: true })).filter((row) => cached(row, SESSIONPAGE_SESSION_CACHE_KEY) === sessionId)) {
    const { [SESSIONPAGE_SESSION_CACHE_KEY]: _unbound, ...cache } = agent.cache ?? {}
    await updateAgent({ guguUserId: agent.gugu_user_id }, { cache }, env)
  }
}

export async function guguAgentUserIdForSession(
  sessionId: string,
  env: NodeJS.ProcessEnv,
  ownerUserId?: string | null,
): Promise<string | null> {
  return (await localAgentForSession(sessionId, env, ownerUserId))?.gugu_user_id ?? null
}

/**
 * The chat this session's agent sits in: the one it was created in, recorded on its roster row once it joined
 * (sessionpage-birth-group-join). The same source as the session's own `<gugu_chat_context>` block, so the prompt's
 * default channel and the tool receipts' channel cannot disagree.
 *
 * ⚠️ 「没有群」有两种,调用方**不该把它们读成同一件事**:不在任何群里是合法常态;**根本查不到这条会话的花名册记录**
 * 更可能是还没供给身份、或键名分了家。两者都退回点对点,所以把原因一起交出去(❌ 不折成一个 `hasGroup:false`)。
 */
export type SessionpageChat =
  | { kind: 'chat'; chatId: string }
  | { kind: 'none'; reason: 'no-roster-record' | 'no-chat' }

export async function sessionpageChatForSession(
  sessionId: string,
  env: NodeJS.ProcessEnv,
): Promise<SessionpageChat> {
  const record = await localAgentForSession(sessionId, env)
  if (!record) return { kind: 'none', reason: 'no-roster-record' }
  const chatId = cached(record, SESSIONPAGE_GROUP_CHAT_CACHE_KEY)
  return chatId ? { kind: 'chat', chatId } : { kind: 'none', reason: 'no-chat' }
}
