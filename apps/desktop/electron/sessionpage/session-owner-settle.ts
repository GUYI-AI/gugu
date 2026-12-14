import { listAgents, updateAgentIfPresent } from '@gugu/core'
import { agentOwnerUserId } from '@gugu/core/local/state/agentOwner'
import { listReapedAgents } from '@gugu/core/local/state/agentTombstones'
import { backfillSessionOwners, sessionOwners } from '../session/main/core/sessions/session-owner'
import { SESSIONPAGE_SESSION_CACHE_KEY as SESSION_CACHE_KEY } from '../session/main/core/sessionpage/sessionpage-session-agent'
import { createLogger } from '../lib/logger'
import { cacheString } from './roster-cache'
import { unregisterEmdashAgent } from './emdash-agent-registry'
import { unregisterLocalSessionDeliveryForAgent } from './local-session-delivery'

/**
 * Where builds before session ownership kept a binding when another account signed in on this computer took the session
 * over (#4277 parking: each account got its own agent for the same session). Read here only, to undo that once; a row a
 * settled session releases keeps the session it was minted for here, inert: no reader binds or routes by this key.
 */
const LEGACY_PARKED_SESSION_CACHE_KEY = 'sessionpage_parked_session_id'

type Roster = Awaited<ReturnType<typeof listAgents>>

/**
 * Who created each session, from what this computer recorded: the earliest agent bound to it with a recorded owner (a
 * session's first agent is minted under the account that created it, at its first start; a session carried over to
 * another account got a later one), else the owner on the tombstone of an agent removed from it.
 */
function sessionCreators(roster: Roster, tombstones: Awaited<ReturnType<typeof listReapedAgents>>): Map<string, string> {
  const earliest = new Map<string, { owner: string; at: number }>()
  for (const agent of roster) {
    const owner = agentOwnerUserId(agent)
    if (!owner || !agent.gugu_user_id) continue
    for (const sessionId of [cacheString(agent.cache, SESSION_CACHE_KEY), cacheString(agent.cache, LEGACY_PARKED_SESSION_CACHE_KEY)]) {
      if (!sessionId) continue
      const held = earliest.get(sessionId)
      if (!held || agent.created_at < held.at) earliest.set(sessionId, { owner, at: agent.created_at })
    }
  }
  const creators = new Map([...earliest].map(([sessionId, { owner }]) => [sessionId, owner]))
  for (const tombstone of [...tombstones].sort((a, b) => a.reaped_at.localeCompare(b.reaped_at))) {
    if (tombstone.conversation_id && tombstone.owner_user_id && !creators.has(tombstone.conversation_id)) {
      creators.set(tombstone.conversation_id, tombstone.owner_user_id)
    }
  }
  return creators
}

/**
 * At start, before the roster's bindings are registered: every session gets the owner its records name, and a session an
 * earlier build carried over to another account goes back to its owner. The other account's agent for it is archived on
 * this computer (its cloud identity stays); the owner's own agent, parked meanwhile, is bound again. Nothing is deleted.
 * Idempotent: a settled computer changes nothing.
 */
export async function settleSessionOwners(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const roster = await listAgents(env, { includeGuests: true })
  const filled = backfillSessionOwners(sessionCreators(roster, await listReapedAgents(env)))
  const owners = sessionOwners()
  let released = 0
  let restored = 0
  for (const agent of roster) {
    const sessionId = cacheString(agent.cache, SESSION_CACHE_KEY)
    const owner = agentOwnerUserId(agent)
    const sessionOwner = sessionId ? owners.get(sessionId) : null
    if (!agent.gugu_user_id || !owner || !sessionOwner || owner === sessionOwner) continue
    await updateAgentIfPresent({ guguUserId: agent.gugu_user_id }, () => ({
      status: 'archived',
      cache: { [SESSION_CACHE_KEY]: null, [LEGACY_PARKED_SESSION_CACHE_KEY]: sessionId },
    }), env)
    unregisterEmdashAgent(agent.gugu_user_id)
    unregisterLocalSessionDeliveryForAgent(agent.gugu_user_id, sessionId)
    released++
  }
  const bound = new Set((await listAgents(env, { includeGuests: true }))
    .map((agent) => cacheString(agent.cache, SESSION_CACHE_KEY)).filter(Boolean))
  for (const agent of roster) {
    const sessionId = cacheString(agent.cache, LEGACY_PARKED_SESSION_CACHE_KEY)
    if (!agent.gugu_user_id || !sessionId || bound.has(sessionId)) continue
    if (agentOwnerUserId(agent) !== owners.get(sessionId)) continue
    await updateAgentIfPresent({ guguUserId: agent.gugu_user_id }, () => ({
      cache: { [LEGACY_PARKED_SESSION_CACHE_KEY]: null, [SESSION_CACHE_KEY]: sessionId },
    }), env)
    bound.add(sessionId)
    restored++
  }
  if (filled || released || restored) {
    createLogger('sessionpage/session-owner').info({ filled, released, restored }, 'sessions settled to their own accounts')
  }
}
