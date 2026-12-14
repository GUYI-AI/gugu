import type { LocalAgentRecord } from '@gugu/core'
import type { SessionArchivalState } from '@gugu/core/shared/sessionArchival'
import { cacheString } from './roster-cache'

/**
 * Where builds before session ownership kept a binding when another account signed in on this computer took the session
 * over (#4277 parking: each account got its own agent for the same session). Read only to undo that once and to publish a
 * released row's archive; a row a settled session releases keeps the session it was minted for here, and no reader binds
 * or routes by this key.
 */
export const LEGACY_PARKED_SESSION_CACHE_KEY = 'sessionpage_parked_session_id'

/**
 * When and in which archive interval a released row was archived. Its own account's sidebar hides an agent only once the
 * cloud identity says its session is archived, so the archival outbox publishes this as that agent's archive
 * (releasedArchivalState); the session itself stays live under its owner.
 */
export const RELEASED_AT_CACHE_KEY = 'sessionpage_released_at'
export const RELEASE_INTERVAL_CACHE_KEY = 'sessionpage_release_interval_id'

/** A released row's archive as its own account sees it: archived since its release, never restored. Null for any other row. */
export function releasedArchivalState(agent: LocalAgentRecord): SessionArchivalState | null {
  const sessionId = cacheString(agent.cache, LEGACY_PARKED_SESSION_CACHE_KEY)
  const archivedAt = cacheString(agent.cache, RELEASED_AT_CACHE_KEY)
  const id = cacheString(agent.cache, RELEASE_INTERVAL_CACHE_KEY)
  if (!sessionId || !archivedAt || !id) return null
  return { sessionId, archivedAt, revision: 1, intervals: [{ id, archivedAt, restoredAt: null }] }
}
