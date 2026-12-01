import { pendingInputPosition, pendingPromptLanded, pendingPromptNativeEcho, type PendingPrompt } from '@session-chat/state/pending-prompt'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import type { LifeView } from '@/session/shared/core/sessions/session-life'
import { lifeHoldIsFailure } from '@/session/shared/core/sessions/session-life'
import { sessionInputBaseline } from './pendingSessionInput'
import { messageForUser } from './userFacingError'
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'
import { translateSessionMessage } from '@renderer/localization/locale-store'

// Existing-session human sends also use session-direct; only envelopes identify an agent delivery.
export function isTranscriptDelivery(input: Pick<LifeView['pending']['items'][number], 'kind' | 'state' | 'text'>): boolean {
  return input.kind === 'inbox-batch' || input.kind === 'session-direct'
}

const heldRow = (row: Pick<LifeView['pending']['items'][number], 'state'>): boolean => row.state === 'queued' || row.state === 'dispatching'

/** The host holds this session's input for the person's choice (`LifeView.awaitsPerson`): nothing failed, nothing is running. */
export function awaitsChoice(view: Pick<LifeView, 'hold' | 'awaitsPerson'> | null | undefined): boolean {
  return view?.hold === 'start-failed' && view.awaitsPerson === true
}

/** How an input held for that choice is drawn: waiting, pointing at the choice in the session's condition row. */
export function awaitingChoiceDelivery(): NonNullable<PendingPrompt['delivery']> {
  return { state: 'waiting', reason: translateSessionMessage('transcript.waitingForEngineChoice') }
}

/** A failed or unknown row the host lets a person discard (it is settled: nothing sends it again). */
export function settledHostRow(view: LifeView | null | undefined, messageId: string): boolean {
  return !!view?.pending.items.some(row => row.messageId === messageId && row.discardable && (row.state === 'failed' || row.state === 'unknown'))
}

/** The receiver's host queue and native transcript share one incoming-delivery projection on every surface. */
export function projectSessionPendingDeliveries(previous: readonly PendingPrompt[], view: LifeView | null,
  turns: readonly TranscriptTurn[], starting?: PendingPrompt['starting']): PendingPrompt[] {
  if (!view) return previous.filter(input => (input.delivery?.state !== 'accepted' && input.delivery?.state !== 'receiving')
    || (!input.nativeEcho && !pendingPromptLanded(input, turns)));
  // Held for the person's choice, every held row is drawn here as waiting: the person's first message too, which a failure
  // draws as a failed turn instead (acp-chat-store `_drawQueuedTurns`).
  const rows = view?.pending.items.filter(row => isTranscriptDelivery(row) || (awaitsChoice(view) && heldRow(row))) ?? []
  const ids = new Set([...previous.map(input => input.id), ...rows.map(row => row.messageId)])
  return [...ids].flatMap(id => {
    const prior = previous.find(input => input.id === id)
    const row = rows.find(input => input.messageId === id)
    if (!prior && !row) return []
    // A settled input left the host: it was discarded, or its unknown outcome was settled from durable history.
    if ((prior?.delivery?.state === 'unknown' || prior?.delivery?.state === 'failed') && !row) return []
    const input: PendingPrompt = prior ?? { id, text: row!.text, sentAt: row!.sentAt, received: readDeliveryEnvelope(row!.text) !== null,
      hostSequence: row!.seq, baselineMessageIds: sessionInputBaseline(turns).baseline,
      afterTurnId: turns.at(-1)?.id, held: true,
      position: pendingInputPosition(turns.at(-1)) }
    const failedStart = view !== null && lifeHoldIsFailure(view.hold) && !!row && heldRow(row)
    const stopped = view?.hold === 'user-stop' && row?.state === 'queued'
    const delivery: NonNullable<PendingPrompt['delivery']> = row?.state === 'unknown'
      ? { state: 'unknown', retryable: row.resendable === true, error: row.failure ? messageForUser(row.failure) : undefined }
      : failedStart && awaitsChoice(view) ? awaitingChoiceDelivery()
      : row?.state === 'failed' || failedStart
        ? { state: 'failed', retryable: failedStart || row?.resendable === true, error: messageForUser(row?.failure ?? view?.failure?.message ?? '') }
        : row?.state === 'accepted' || (!row && view) ? { state: 'receiving' }
          : stopped ? { state: 'accepted' }
          : prior?.delivery?.state === 'accepted' ? prior.delivery : { state: 'receiving' }
    const next = { ...input, starting, stopped, delivery, nativeEcho: pendingPromptNativeEcho(input, turns) }
    return !stopped && (delivery.state === 'accepted' || delivery.state === 'receiving') && next.nativeEcho ? [] : [next]
  }).sort((a, b) => (a.hostSequence ?? 0) - (b.hostSequence ?? 0))
}

/** Unknown receipts may already belong to an older page. Resolve those pages before publishing a tail bubble. */
export const PENDING_DELIVERY_HISTORY_BUDGET = { pages: 6, bytes: 768 * 1024, milliseconds: 1500 } as const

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
    const size = new TextEncoder().encode(JSON.stringify(page.turns)).byteLength
    bytes += size
    if (bytes > budget.bytes) { reason = 'bytes'; break }
    turns = [...page.turns, ...turns]
    more = page.hasOlder
  }
  if (!more) reason = 'end'
  return { turns, hasOlder: more, pages, bytes, reason, milliseconds: Date.now() - started }
}
