import { pendingInputPosition, pendingPromptLanded, pendingPromptNativeEcho, type PendingPrompt } from '@session-chat/state/pending-prompt'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import type { LifeView } from '@/session/shared/core/sessions/session-life'
import { lifeHoldIsFailure } from '@/session/shared/core/sessions/session-life'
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

type DeliveryRow = LifeView['pending']['items'][number]
type DeliveryReceipt = NonNullable<PendingPrompt['delivery']>

function hostDeliveryPrompt(id: string, row: DeliveryRow, turns: readonly TranscriptTurn[]): PendingPrompt {
  return {
    id, text: row.text, sentAt: row.sentAt, received: readDeliveryEnvelope(row.text) !== null,
    hostSequence: row.seq, baselineMessageIds: sessionInputBaseline(turns).baseline,
    afterTurnId: turns.at(-1)?.id, held: true, position: pendingInputPosition(turns.at(-1)),
  }
}

function deliveryFailure(row: DeliveryRow | undefined, view: LifeView, failedStart: boolean): DeliveryReceipt | undefined {
  if (row?.state === 'unknown') {
    return { state: 'unknown', retryable: row.resendable === true, error: row.failure ? messageForUser(row.failure) : undefined }
  }
  if (row?.state === 'failed' || failedStart) {
    return { state: 'failed', retryable: failedStart || row?.resendable === true, error: messageForUser(row?.failure ?? view.failure?.message ?? '') }
  }
}

function deliveryReceipt(row: DeliveryRow | undefined, view: LifeView, prior: PendingPrompt | undefined,
  failedStart: boolean, stopped: boolean): DeliveryReceipt {
  const failure = deliveryFailure(row, view, failedStart)
  if (failure) return failure
  return row?.state === 'accepted' || (!row && view) ? { state: 'receiving' }
    : stopped ? { state: 'accepted' }
    : prior?.delivery?.state === 'accepted' ? prior.delivery : { state: 'receiving' }
}

function keepDeliveryWithoutHost(input: PendingPrompt, turns: readonly TranscriptTurn[]): boolean {
  return (input.delivery?.state !== 'accepted' && input.delivery?.state !== 'receiving')
    || (!input.nativeEcho && !pendingPromptLanded(input, turns))
}

function settledDeliveryLeftHost(prior: PendingPrompt | undefined, row: DeliveryRow | undefined): boolean {
  return (prior?.delivery?.state === 'unknown' || prior?.delivery?.state === 'failed') && !row
}

function hiddenByNativeEcho(input: PendingPrompt, stopped: boolean, delivery: DeliveryReceipt): boolean {
  return !stopped && (delivery.state === 'accepted' || delivery.state === 'receiving') && !!input.nativeEcho
}

/** The receiver's host queue and native transcript share one incoming-delivery projection on every surface. */
export function projectSessionPendingDeliveries(previous: readonly PendingPrompt[], view: LifeView | null,
  turns: readonly TranscriptTurn[], starting?: PendingPrompt['starting']): PendingPrompt[] {
  if (!view) return previous.filter(input => keepDeliveryWithoutHost(input, turns))
  const rows = view.pending.items.filter(isTranscriptDelivery)
  const ids = new Set([...previous.map(input => input.id), ...rows.map(row => row.messageId)])
  return [...ids].flatMap(id => {
    const prior = previous.find(input => input.id === id)
    const row = rows.find(input => input.messageId === id)
    if (!prior && !row) return []
    // A settled input left the host: it was discarded, or its unknown outcome was settled from durable history.
    if (settledDeliveryLeftHost(prior, row)) return []
    const input = prior ?? hostDeliveryPrompt(id, row!, turns)
    const failedStart = lifeHoldIsFailure(view.hold) && (row?.state === 'queued' || row?.state === 'dispatching')
    const stopped = view.hold === 'user-stop' && row?.state === 'queued'
    const delivery = deliveryReceipt(row, view, prior, failedStart, stopped)
    const next = { ...input, starting, stopped, delivery, nativeEcho: pendingPromptNativeEcho(input, turns) }
    return hiddenByNativeEcho(next, stopped, delivery) ? [] : [next]
  }).sort((a, b) => (a.hostSequence ?? 0) - (b.hostSequence ?? 0))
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
    const size = new TextEncoder().encode(JSON.stringify(page.turns)).byteLength
    bytes += size
    if (bytes > budget.bytes) { reason = 'bytes'; break }
    turns = [...page.turns, ...turns]
    more = page.hasOlder
  }
  if (!more) reason = 'end'
  return { turns, hasOlder: more, pages, bytes, reason, milliseconds: Date.now() - started }
}
