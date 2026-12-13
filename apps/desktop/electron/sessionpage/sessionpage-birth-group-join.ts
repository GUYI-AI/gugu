// An agent born in a chat (`session_spawn` chat_id, an App's spawnAgent chat, a new agent in a group) is admitted there
// by its own mint (identity.provision_agent_in_chat: the mint and `chat.add_group_agent` in one transaction), before its
// session exists; a chat that refuses it fails the creation (session-birth-identity.ts). What is left here, after the
// identity landed in its seat: save the folder the creator picked for that chat.
//
// A save that fails, or a join recorded by an older client that minted first and joined afterwards, is kept on the
// agent's roster row (so it survives a restart) and announced, and the session page shows it as a condition with a
// retry (`birthGroupJoin` / `retryBirthGroupJoin` on the shell port). The retry joins (idempotent: `already_member`) and
// saves again; a transaction the database rolled back for concurrency (40P01, 40001) is retried on a short schedule.
import { errorSentence } from '@gugu/session-shared'
import { LAST_AGENT_MOUNT_SETTING, mountGroupFolder, type GroupMountsRpcClient } from '@gugu/core/cloud/groupMounts'
import { updateUserSettingsKey, type SettingsTableClient } from '@gugu/core/cloud/userSettings'
import { createGroupAdmin } from '@gugu/core/cloud/groupAdmin'
import { listAgents, updateAgent } from '@gugu/core'
import type { BirthGroup } from '../../src/session/shared/core/sessions/create-session'
import type { SessionShellBirthGroupJoin } from '../../src/session/shared/lib/ipc/shell-port'
import { localAgentForSession, SESSIONPAGE_BIRTH_JOIN_FAILED_CACHE_KEY } from '@main/core/sessionpage/sessionpage-session-agent'
import { makeChatClient, makeIdentityClient } from '../supabase'
import type { createLogger } from '../lib/logger'

/** Roster cache key: the birth chat this agent has not joined yet, and why (absent = nothing pending). */
const BIRTH_GROUP_JOIN_CACHE_KEY = SESSIONPAGE_BIRTH_JOIN_FAILED_CACHE_KEY

type PendingJoin = BirthGroup & { reason: string }

/** SQLSTATEs for "the database rolled this transaction back because of a concurrent one; run it again". */
const TRANSIENT_CODES = new Set(['40P01', '40001'])

const retryDelaysMs: readonly number[] = [2_000, 8_000]

const listeners = new Set<(event: { sessionId: string; join: SessionShellBirthGroupJoin | null }) => void>()
/** A born-in-chat join failed, or a retry settled it (join null). Returns unsubscribe. */
export function onSessionpageBirthGroupJoin(
  listener: (event: { sessionId: string; join: SessionShellBirthGroupJoin | null }) => void,
): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function pendingOf(cache: Record<string, unknown> | null | undefined): PendingJoin | null {
  const value = cache?.[BIRTH_GROUP_JOIN_CACHE_KEY] as Partial<PendingJoin> | undefined
  if (!value || typeof value.chatId !== 'string' || !value.chatId) return null
  return { chatId: value.chatId, asTask: value.asTask === true, ...(value.folder && { folder: value.folder }), reason: typeof value.reason === 'string' ? value.reason : '' }
}

/**
 * Joins `group` as `ownerUserId`; retries only transient rollbacks. Returns what the group answered (`seated`: joined or
 * already a member; queued for approval is the group's own decision, not a seat), else the error the last attempt ended with.
 */
async function attemptJoin(
  accessToken: string,
  ownerUserId: string,
  group: BirthGroup,
  agentUserId: string,
  log: ReturnType<typeof createLogger>,
): Promise<{ seated: boolean } | { reason: string }> {
  for (let attempt = 0; ; attempt++) {
    try {
      const data = await createGroupAdmin(makeChatClient(accessToken), ownerUserId).addAgent(group.chatId, agentUserId, { asTask: group.asTask })
      log.info({ agentUserId, chatId: group.chatId, asTask: group.asTask, status: data.status, attempt }, 'agent born in a chat: asked to join it, the group answered')
      return { seated: data.status !== 'pending_approval' }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const code = (error as { code?: unknown } | null)?.code
      const delay = typeof code === 'string' && TRANSIENT_CODES.has(code) ? retryDelaysMs[attempt] : undefined
      if (delay === undefined) {
        log.error({ agentUserId, chatId: group.chatId, code, attempt, error: message }, 'agent born in a chat could not join it')
        return { reason: message }
      }
      log.warn({ agentUserId, chatId: group.chatId, code, attempt, error: message }, 'agent born in a chat: join rolled back by a concurrent transaction — retrying')
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
}

/** The session page's retry: join (idempotent), then save the folder. */
async function admitAndMount(accessToken: string, ownerUserId: string, group: BirthGroup, agentUserId: string, log: ReturnType<typeof createLogger>) {
  const admission = await attemptJoin(accessToken, ownerUserId, group, agentUserId, log)
  if ('reason' in admission) return { seated: false, pending: { chatId: group.chatId, asTask: group.asTask, reason: admission.reason } }
  return mountAfterAdmission(accessToken, ownerUserId, group, admission.seated, log)
}

/** Publish only an explicit picker choice, after both the identity and the seat exist. Mount writes are idempotent. */
async function mountAfterAdmission(accessToken: string, ownerUserId: string, group: BirthGroup, seated: boolean, log: ReturnType<typeof createLogger>) {
  if (!seated || !group.folder) return { seated, pending: null }
  const { deviceId, path } = group.folder
  const identity = makeIdentityClient(accessToken)
  try {
    await mountGroupFolder(identity as unknown as GroupMountsRpcClient, { chatId: group.chatId, deviceId, path })
    await updateUserSettingsKey(identity as unknown as SettingsTableClient, ownerUserId, 'user', LAST_AGENT_MOUNT_SETTING,
      (current) => ({ ...(current && typeof current === 'object' ? current : {}), [group.chatId]: { deviceId, path } }))
    return { seated: true, pending: null }
  } catch (error) {
    const reason = errorSentence(error instanceof Error ? error.message : String(error)).split(/\r?\n/, 1)[0] ?? ''
    log.error({ chatId: group.chatId, error }, 'could not save the folder after group admission')
    return { seated: true, pending: { ...group, reason } }
  }
}

async function settle(
  env: NodeJS.ProcessEnv,
  sessionId: string,
  agentUserId: string,
  pending: PendingJoin | null,
): Promise<SessionShellBirthGroupJoin | null> {
  const current = (await listAgents(env, { includeGuests: true })).find((a) => a.gugu_user_id === agentUserId)
  const cache: Record<string, unknown> = { ...(current?.cache ?? {}) }
  if (pending) cache[BIRTH_GROUP_JOIN_CACHE_KEY] = pending
  else delete cache[BIRTH_GROUP_JOIN_CACHE_KEY]
  await updateAgent({ guguUserId: agentUserId }, { cache }, env)
  const join = pending ? { chatId: pending.chatId, reason: pending.reason } : null
  for (const listener of listeners) {
    try { listener({ sessionId, join }) } catch { /* a listener's failure is its own */ }
  }
  return join
}

/**
 * Run by provisioning once the identity has landed, already admitted by its mint (`seated`; false = queued for the chat's
 * approval). Saves the picked folder. Returns the chat the agent now sits in ('' = none).
 */
export async function recordBirthSeat(input: {
  env: NodeJS.ProcessEnv
  accessToken: string
  ownerUserId: string
  sessionId: string
  agentUserId: string
  group: BirthGroup | null | undefined
  seated: boolean
  log: ReturnType<typeof createLogger>
}): Promise<string> {
  const { group } = input
  if (!group) return ''
  const answer = await mountAfterAdmission(input.accessToken, input.ownerUserId, group, input.seated, input.log)
  if (group.folder) {
    const { clearBirthFolder } = await import('@main/core/sessions/session-birth-group')
    clearBirthFolder(input.sessionId)
  }
  if (!answer.pending) return answer.seated ? group.chatId : ''
  // The identity itself landed; recording the failed join must not turn it into a failed mint.
  await settle(input.env, input.sessionId, input.agentUserId, answer.pending).catch((error: unknown) => {
    input.log.error({ agentUserId: input.agentUserId, chatId: group.chatId, error: error instanceof Error ? error.message : String(error) },
      'agent born in a chat: could not record the failed join')
  })
  return answer.seated ? group.chatId : ''
}

/** What the session page shows: the birth chat this session's agent has not joined, or null. */
export async function sessionpageBirthGroupJoin(sessionId: string, env: NodeJS.ProcessEnv, ownerUserId: string): Promise<SessionShellBirthGroupJoin | null> {
  const pending = pendingOf((await localAgentForSession(sessionId, env, ownerUserId))?.cache)
  return pending ? { chatId: pending.chatId, reason: pending.reason } : null
}

/** The session page's retry: one more join (with the same transient retries); returns what is still pending. */
export async function retrySessionpageBirthGroupJoin(
  sessionId: string,
  env: NodeJS.ProcessEnv,
  auth: { accessToken: string; userId: string },
  log: ReturnType<typeof createLogger>,
): Promise<SessionShellBirthGroupJoin | null> {
  const agent = await localAgentForSession(sessionId, env, auth.userId)
  const pending = pendingOf(agent?.cache)
  if (!agent?.gugu_user_id || !pending) return null
  const answer = await admitAndMount(auth.accessToken, auth.userId, pending, agent.gugu_user_id, log)
  return settle(env, sessionId, agent.gugu_user_id, answer.pending)
}
