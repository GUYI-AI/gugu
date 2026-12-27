import { randomUUID } from 'node:crypto'
import { ATTENTION_CURSOR_AHEAD } from '../../desktop/src/session/shared/core/sessions/attentionEvents.ts'

/** The bell's keep window (notification-center.ts); a bell meeting this phone for the first time reads this far back. */
const KEEP_MS = 7 * 24 * 60 * 60 * 1000
const PAGE = 200

/**
 * The one way a phone agent goes into a failure or a wait: it is unread until seen, and one row is appended to this phone's
 * attention log, the desktop activity journal's `agent.status` error / needs_user rows (activity/journal.ts `attention`).
 * Rows are never rewritten. `seq` is given when it happens, so a cursor never skips an event written later for an earlier job.
 */
export function enterAttention(state, agent, status) {
  const at = Date.now()
  agent.status = status; agent.agentStatusSeen = 0
  state.attentionSeq = (state.attentionSeq ?? 0) + 1
  state.attention = [...(state.attention ?? []).filter(event => event.at >= at - KEEP_MS),
    { event_id: randomUUID(), seq: state.attentionSeq, at, session_id: agent.sessionId, status, detail: status === 'needs_user' ? 'question' : null, unseen: true }]
}

/**
 * When the agent went into the failure or wait it is still in, from that row of the log: the session's time while it stays
 * there, as a computer host reports it. The bell matches its entry by it (an error: the same time; a wait: nothing later).
 */
export function attentionSince(state, agent) {
  const row = state.attention?.findLast(event => event.session_id === agent.sessionId)
  return row && row.status === agent.status ? new Date(row.at).toISOString() : null
}

/** `sessions.attentionEvents(after)`: the page after `after` (null: the last 7 days), with each session's name and agent now. */
export function attentionEvents(store, after) {
  const high = store.state.attentionSeq ?? 0
  if (after !== null && after > high) throw new Error(`${ATTENTION_CURSOR_AHEAD}: cursor ${after} is beyond this journal (last ${high})`)
  const since = after === null ? Date.now() - KEEP_MS : 0
  const rows = (store.state.attention ?? []).filter(event => event.seq > (after ?? 0) && event.at >= since)
  const page = rows.slice(0, PAGE)
  const agents = new Map(Object.values(store.state.agents).map(agent => [agent.sessionId, agent]))
  const more = rows.length > PAGE
  return {
    events: page.map(event => ({ ...event, title: agents.get(event.session_id)?.displayName ?? null, agentUserId: agents.get(event.session_id)?.agentUserId ?? null })),
    cursor: more ? page.at(-1).seq : high,
    more,
  }
}
