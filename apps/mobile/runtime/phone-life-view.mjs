import { waitingPrompts } from '../../desktop/src/session/shared/core/sessions/session-life.ts'

let version = 0

/**
 * @@@phone-waits - Decided once, when the host takes the person's message, as a computer does (`SessionLife.waiting`), and
 * kept on the input: it waits in the queue above the composer when something goes before it, and does not move between
 * the queue and the conversation while it is queued. A phone runs one turn at a time for all its agents, and an insert
 * does not wait behind its own turn.
 *
 * `queued`: the inputs this phone already holds, `{sessionId, held, queueEdit}`. `running`: the session whose turn runs
 * now, or null.
 */
export function phoneWaits({ sessionId, steer = false, running = null, queued }) {
  if (steer && running === sessionId) return false
  return running !== null || queued.some(row => row.sessionId === sessionId || (!row.held && !row.queueEdit))
}

/**
 * @@@phone-life-view - A phone host's queued inputs in the shape every host gives a page (`LifeView`, and the queue
 * feed of its timeline), written once for the Android host and, through JavaScriptCore, the iPhone's.
 *
 * `rows`: every queued input of this phone, in the order they go:
 * `{sessionId, messageId, text, from: 'owner' | 'chat' | 'session', sentAt, annotations, waits, held, queueEdit, inserted}`.
 */
export function phoneLifeView({ sessionId, archived = false, rows }) {
  const items = rows.flatMap((row, seq) => row.sessionId !== sessionId ? [] : [{
    seq, messageId: row.messageId, text: row.text, preview: row.text.slice(0, 160),
    kind: row.from === 'owner' ? 'ordinary' : row.from === 'chat' ? 'inbox-batch' : 'session-direct',
    sentAt: row.sentAt, state: 'queued', failure: null,
    ...(row.annotations?.length ? { annotations: row.annotations } : {}),
    ...(row.queueEdit ? { queueEdit: row.queueEdit } : {}),
    ...(row.waits ? { waits: true } : {}), ...(row.inserted ? { inserted: true } : {}), ...(row.held ? { held: true } : {}),
  }])
  // Versions order one host's views; a restarted host must not count from below what a reader already holds.
  version = Math.max(Date.now(), version + 1)
  const view = { sessionId, version, kind: archived ? 'archived' : 'ready', stage: null,
    hold: items.some(item => item.held) ? 'user-stop' : null, failure: null, lastExit: null, nativeSession: null,
    pending: { count: items.length, items } }
  return { view, queue: waitingPrompts(view) }
}
