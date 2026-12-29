import { listAgents, updateAgent, type LocalAgentRecord } from '@gugu/core'
import { AGENT_OWNER_CACHE_KEY, agentOwnerUserId, agentsForOwner } from '@gugu/core/local/state/agentOwner'
import { AGENT_CLOUD_IDENTITY_STATE_CACHE_KEY } from '@gugu/core/local/state/agentCloudIdentity'

/** Roster cache keys written by the host's session-page provisioning flow. */
export const SESSIONPAGE_SESSION_CACHE_KEY = 'emdash_session_id'
export const SESSIONPAGE_PROJECT_CACHE_KEY = 'emdash_project_id'
export const SESSIONPAGE_GROUP_CHAT_CACHE_KEY = 'sessionpage_group_chat_id'
/** The person's private chat with the session's agent (provisioning's `DIRECT_CHAT_CACHE_KEY`). */
export const SESSIONPAGE_DIRECT_CHAT_CACHE_KEY = 'sessionpage_direct_chat_id'
/**
 * owner:这条记录的 agent 归哪个咕咕账号(缓存云端 identity.users.owner_user_id 这个既有事实;老记录没有这格,
 * 首次被打开时补上)。会话库按账号分目录(session-data-dir.ts),所以一条会话只会绑一个账号的 agent。
 */
export const SESSIONPAGE_OWNER_CACHE_KEY: typeof AGENT_OWNER_CACHE_KEY = AGENT_OWNER_CACHE_KEY

function cached(record: LocalAgentRecord | null, key: string): string {
  const value = record?.cache?.[key]
  return typeof value === 'string' ? value : ''
}

/** The birth chat this agent has not joined, and why: written by sessionpage-birth-group-join when a join fails. */
export const SESSIONPAGE_BIRTH_JOIN_FAILED_CACHE_KEY = 'sessionpage_birth_group_join_failed'

/** The chat a session was created in, and whether its agent holds a seat there. */
type BirthChatSeat = { chatId: string; membership: 'member' | 'unconfirmed'; joinFailure?: string }

/**
 * Whether this session's agent sits in the chat it was created in — the one rule its opening context and session_get
 * both read. The roster names the chat only once a join seated the agent there (a join pending approval or refused
 * leaves it ''), and only after the identity landed (rows from before #5331 carry no state: those landed long ago).
 * A refused join keeps its reason on the roster. null: the session was created in no chat.
 */
export function birthChatSeat(record: LocalAgentRecord | null, bornInChatId: string | null | undefined): BirthChatSeat | null {
  const seated = cached(record, SESSIONPAGE_GROUP_CHAT_CACHE_KEY).trim()
  const chatId = seated || bornInChatId?.trim() || ''
  if (!chatId) return null
  const landed = !['pending', 'failed'].includes(cached(record, AGENT_CLOUD_IDENTITY_STATE_CACHE_KEY).trim())
  const failed = record?.cache?.[SESSIONPAGE_BIRTH_JOIN_FAILED_CACHE_KEY] as { chatId?: unknown; reason?: unknown } | undefined
  const joinFailure = failed?.chatId === chatId && typeof failed.reason === 'string' && failed.reason.trim() ? failed.reason.trim() : undefined
  return { chatId, membership: seated && landed ? 'member' : 'unconfirmed', ...(joinFailure ? { joinFailure } : {}) }
}

/** Resolve the local roster identity for a session-page conversation without importing host modules.
 *  #4277 传了 ownerUserId 就按当下账号看:活动行归别家 ⇒ 对这个账号「还没有身份」,返回 null。 */
export async function localAgentForSession(
  sessionId: string,
  env: NodeJS.ProcessEnv,
  ownerUserId?: string | null,
): Promise<LocalAgentRecord | null> {
  const owned = agentsForOwner(await listAgents(env, { includeGuests: true }), ownerUserId, { includeArchived: true })
    .filter((agent) => agent.cache?.[SESSIONPAGE_SESSION_CACHE_KEY] === sessionId)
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

/** The agent's one session on this computer, by the roster's binding (none: it does not live here). */
export async function boundAppScheduleSession(ownerId: string, agentId: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  const found = new Set(agentsForOwner(await listAgents(env, { includeGuests: true }), ownerId)
    .filter((agent) => agent.gugu_user_id === agentId)
    .map((agent) => agent.cache?.[SESSIONPAGE_SESSION_CACHE_KEY])
    .filter((id): id is string => typeof id === 'string' && id.length > 0));
  if (found.size > 1) throw Object.assign(new Error('This agent is bound to more than one session here'), { code: 'failed' });
  return [...found][0] ?? null;
}

/** The owner's agents that live on this computer, each with its session, by the roster's binding. */
export async function boundAgentSessions(ownerId: string, env: NodeJS.ProcessEnv): Promise<Map<string, string>> {
  return new Map(agentsForOwner(await listAgents(env, { includeGuests: true }), ownerId).flatMap((agent) => {
    const sessionId = cached(agent, SESSIONPAGE_SESSION_CACHE_KEY)
    return sessionId && agent.gugu_user_id ? [[agent.gugu_user_id, sessionId] as const] : []
  }))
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
    await updateAgent({ guguUserId: agent.gugu_user_id }, { cache: { [SESSIONPAGE_SESSION_CACHE_KEY]: null } }, env)
  }
}

export async function guguAgentUserIdForSession(
  sessionId: string,
  env: NodeJS.ProcessEnv,
  ownerUserId?: string | null,
): Promise<string | null> {
  return (await localAgentForSession(sessionId, env, ownerUserId))?.gugu_user_id ?? null
}
