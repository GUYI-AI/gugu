import { pendingPromptLanded, type PendingPrompt } from '@session-chat/state/pending-prompt'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { lifeHoldIsFailure, waitingMessage, type LifeView } from '@/session/shared/core/sessions/session-life'
import { sessionInputBaseline } from '../pendingSessionInput'
import { messageForUser } from '../userFacingError'
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'

/** A failed or unknown row the host lets a person discard (it is settled: nothing sends it again). */
export function settledHostRow(view: LifeView | null | undefined, messageId: string): boolean {
  return !!view?.pending.items.some(row => row.messageId === messageId && row.discardable && (row.state === 'failed' || row.state === 'unknown'))
}

function deliveryReceipt(row: LifeView['pending']['items'][number] | undefined, view: LifeView): NonNullable<PendingPrompt['delivery']> {
  if (row?.state === 'unknown') return { state: 'unknown', retryable: row.resendable === true,
    error: row.failure ? messageForUser(row.failure) : undefined }
  const failedStart = lifeHoldIsFailure(view.hold) && (row?.state === 'queued' || row?.state === 'dispatching')
  if (failedStart && view.awaitsPerson) return { state: 'awaiting-choice' }
  if (row?.state === 'failed' || failedStart) return { state: 'failed', retryable: failedStart || row.resendable === true,
    error: messageForUser(row.failure ?? view.failure?.message ?? '') }
  // The host settled it as taken by the agent: it waits for nothing more (`takenDelivery`), echoed or not.
  if (!row || row.state === 'accepted') return { state: 'accepted' }
  return { state: 'receiving' }
}

/** Not in the conversation yet: the queue above the composer draws it. A message sent while the agent worked goes once
 * the turn before it has ended; a phone page (`tail`: its last turn) may still draw that turn running, and the message
 * stays in its queue until the page has the end, or it would land under the running turn and be pushed down a row when
 * the turn's end arrives (#2367). An inserted message belongs in the running turn and never waits for its end. What the
 * person's stop held waits there too (`waitingMessage`). */
export function waitingInQueue(view: LifeView | null | undefined, row: LifeView['pending']['items'][number], tail?: TranscriptTurn): boolean {
  if (view?.awaitsPerson) return false
  if (waitingMessage(row)) return true
  if (row.waits !== true) return false
  return row.state === 'dispatching' && !row.inserted && !!tail && !tail.outcome
    && !tail.items.some(item => item.kind === 'message' && item.role === 'user' && item._meta?.guguClientMessageId === row.messageId)
}

/** A failure sent before the first turn held, while older pages are unread, waits for its page: drawn now it would top the history. */
function beforeHeldHistory(input: PendingPrompt, first: number | undefined): boolean {
  return input.delivery?.state === 'failed' && input.sentAt !== undefined && first !== undefined && input.sentAt < first
}

/** Every row the host holds, typed or delivered, has this one projection on every surface: the sender's copy gives it up once
 * the host holds it (`projectSessionPendingInput`). A message waiting in the queue above the composer is drawn there until it goes. */
export function projectSessionPendingDeliveries(previous: readonly PendingPrompt[], view: LifeView | null,
  turns: readonly TranscriptTurn[], starting?: PendingPrompt['starting'], hasOlder = false): PendingPrompt[] {
  if (!view) return previous.filter(input => (input.delivery?.state !== 'accepted' && input.delivery?.state !== 'receiving')
    || !pendingPromptLanded(input, turns))
  const rows = view.pending.items.filter(row => !waitingInQueue(view, row))
  // A row that waits in the queue is drawn there, whatever this projection drew before (a stop held it after it went).
  const waiting = new Set(view.pending.items.filter(row => !rows.includes(row)).map(row => row.messageId))
  const ids = new Set([...previous.map(input => input.id), ...rows.map(row => row.messageId)].filter(id => !waiting.has(id)))
  const tail = turns.at(-1)
  return [...ids].flatMap(id => {
    const prior = previous.find(input => input.id === id)
    const row = rows.find(input => input.messageId === id)
    // The host let go of the row: its message is the timeline's to draw. A copy this page drew stays until the timeline
    // has the message, so there is no frame without it; a failed or unknown one has nothing to wait for.
    if (!row && (!prior || prior.delivery?.state === 'unknown' || prior.delivery?.state === 'failed')) return []
    const input: PendingPrompt = prior ?? { id, text: row!.text, sentAt: row!.sentAt, received: readDeliveryEnvelope(row!.text) !== null,
      hostSequence: row!.seq, baselineMessageIds: sessionInputBaseline(turns).baseline, afterTurnId: tail?.id, held: true,
      ...(row!.annotations?.length ? { annotations: row!.annotations } : {}) }
    const delivery = deliveryReceipt(row, view)
    // Taken by the agent and on the timeline: nothing is left to say of it.
    if (delivery.state === 'accepted' && pendingPromptLanded(input, turns)) return []
    const stopped = view.hold === 'user-stop' && row?.state === 'queued'
    return [{ ...input, starting, delivery, ...(stopped ? { stopped } : {}) }]
  }).filter(input => !hasOlder || !beforeHeldHistory(input, turns[0]?.startedAt)).sort((a, b) => (a.hostSequence ?? 0) - (b.hostSequence ?? 0))
}

/** Unknown receipts may already belong to an older page. Resolve those pages before publishing a tail bubble. */
const PENDING_DELIVERY_HISTORY_BUDGET = { pages: 6, bytes: 768 * 1024, milliseconds: 1500 } as const
/** `readOlder` gives the page before the oldest one read so far, and whether anything lies before that. */
export async function loadPendingDeliveryHistory(newest: readonly TranscriptTurn[], hasOlder: boolean,
  inputs: readonly PendingPrompt[], readOlder: () => Promise<{ turns: TranscriptTurn[]; hasOlder: boolean }>, alive: () => boolean,
  budget: { pages: number; bytes: number; milliseconds: number } = PENDING_DELIVERY_HISTORY_BUDGET) {
  const unknown = inputs.filter(input => input.delivery?.state === 'unknown')
  let turns: TranscriptTurn[] = []
  let more = hasOlder
  let pages = 0, bytes = 0
  let reason: 'matched' | 'end' | 'pages' | 'bytes' | 'timeout' | 'disposed' = 'matched'
  const started = Date.now()
  while (more && alive() && unknown.some(input => !pendingPromptLanded(input, [...turns, ...newest]))) {
    if (pages >= budget.pages) { reason = 'pages'; break }
    const remaining = budget.milliseconds - (Date.now() - started)
    if (remaining <= 0) { reason = 'timeout'; break }
    let timer: ReturnType<typeof setTimeout> | undefined
    const page = await Promise.race([readOlder(), new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), remaining) })])
      .finally(() => clearTimeout(timer))
    pages++
    if (!alive()) { reason = 'disposed'; break }
    if (!page) { reason = 'timeout'; break }
    bytes += new TextEncoder().encode(JSON.stringify(page.turns)).byteLength
    if (bytes > budget.bytes) { reason = 'bytes'; break }
    turns = [...page.turns, ...turns]
    more = page.hasOlder
  }
  return { turns, hasOlder: more, pages, bytes, reason: more ? reason : 'end' as const, milliseconds: Date.now() - started }
}
