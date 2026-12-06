import { pendingInputPosition, pendingPromptLanded, pendingPromptNativeEcho, type PendingPrompt } from '@session-chat/state/pending-prompt'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { lifeHoldIsFailure, type LifeView } from '@/session/shared/core/sessions/session-life'
import { sessionInputBaseline } from '../pendingSessionInput'
import { messageForUser } from '../userFacingError'
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'

// Existing-session human sends also use session-direct; only envelopes identify an agent delivery.
export function isTranscriptDelivery(input: Pick<LifeView['pending']['items'][number], 'kind' | 'state' | 'text'>): boolean {
  return input.kind === 'inbox-batch' || input.kind === 'session-direct'
}

/** A failed or unknown row the host lets a person discard (it is settled: nothing sends it again). */
export function settledHostRow(view: LifeView | null | undefined, messageId: string): boolean {
  return !!view?.pending.items.some(row => row.messageId === messageId && row.discardable && (row.state === 'failed' || row.state === 'unknown'))
}

function deliveryReceipt(row: LifeView['pending']['items'][number] | undefined, view: LifeView,
  prior: PendingPrompt | undefined, stopped: boolean): NonNullable<PendingPrompt['delivery']> {
  if (row?.state === 'unknown') return { state: 'unknown', retryable: row.resendable === true,
    error: row.failure ? messageForUser(row.failure) : undefined }
  const failedStart = lifeHoldIsFailure(view.hold) && (row?.state === 'queued' || row?.state === 'dispatching')
  if (row?.state === 'failed' || failedStart) return { state: 'failed', retryable: failedStart || row.resendable === true,
    error: messageForUser(row.failure ?? view.failure?.message ?? '') }
  if (!row || row.state === 'accepted') return { state: 'receiving' }
  return stopped ? { state: 'accepted' } : prior?.delivery?.state === 'accepted' ? prior.delivery : { state: 'receiving' }
}

/** Closed by its record, or by the host when the record never closed it (an engine that exited mid-turn). */
const turnEnded = (turn: TranscriptTurn | undefined) => !!(turn?.outcome || turn?.hostEnd)

function tailMark(tail: TranscriptTurn | undefined): NonNullable<PendingPrompt['taken']> {
  return { turnId: tail?.id, turnStartedAt: tail?.startedAt, ended: turnEnded(tail) }
}

/**
 * Whether a turn ended after the agent took the delivery: the turn running then has ended, or a later one is the tail.
 * Its record echo is what normally settles it, but nothing guarantees one (a record not read, a line the reader drops);
 * without this the delivery would wait at the bottom forever.
 */
function turnEndedSince(taken: PendingPrompt['taken'], tail: TranscriptTurn | undefined): boolean {
  if (!taken || !tail) return false
  const same = tail.id === taken.turnId || (taken.turnStartedAt !== undefined && tail.startedAt === taken.turnStartedAt)
  return !same || (turnEnded(tail) && !taken.ended)
}

/** A failure sent before the first turn held, while older pages are unread, waits for its page: drawn now it would top the history. */
function beforeHeldHistory(input: PendingPrompt, first: number | undefined): boolean {
  return input.delivery?.state === 'failed' && input.sentAt !== undefined && first !== undefined && input.sentAt < first
}

/** The receiver's host queue and native transcript share one incoming-delivery projection on every surface. */
export function projectSessionPendingDeliveries(previous: readonly PendingPrompt[], view: LifeView | null,
  turns: readonly TranscriptTurn[], starting?: PendingPrompt['starting'], hasOlder = false): PendingPrompt[] {
  if (!view) return previous.filter(input => (input.delivery?.state !== 'accepted' && input.delivery?.state !== 'receiving')
    || (!input.nativeEcho && !pendingPromptLanded(input, turns)))
  const rows = view.pending.items.filter(isTranscriptDelivery)
  const ids = new Set([...previous.map(input => input.id), ...rows.map(row => row.messageId)])
  const tail = turns.at(-1)
  return [...ids].flatMap(id => {
    const prior = previous.find(input => input.id === id)
    const row = rows.find(input => input.messageId === id)
    // Discarded/settled host rows leave the projection; new rows need a prompt to track their echo.
    if (!row && (!prior || prior.delivery?.state === 'unknown' || prior.delivery?.state === 'failed')) return []
    const input: PendingPrompt = prior ?? { id, text: row!.text, sentAt: row!.sentAt, received: readDeliveryEnvelope(row!.text) !== null,
      hostSequence: row!.seq, baselineMessageIds: sessionInputBaseline(turns).baseline, afterTurnId: tail?.id, held: true, position: pendingInputPosition(tail) }
    const stopped = view.hold === 'user-stop' && row?.state === 'queued'
    const delivery = deliveryReceipt(row, view, prior, stopped)
    const nativeEcho = pendingPromptNativeEcho(input, turns)
    const taken = input.taken ?? (row ? undefined : tailMark(tail))
    if (!stopped && (delivery.state === 'accepted' || delivery.state === 'receiving') && (nativeEcho || turnEndedSince(taken, tail))) return []
    return [{ ...input, starting, stopped, delivery, nativeEcho, ...(taken ? { taken } : {}) }]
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
