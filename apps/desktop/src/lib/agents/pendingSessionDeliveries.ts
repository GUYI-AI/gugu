import { endedDelivery, type PendingPrompt } from '@session-chat/state/pending-prompt'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { lifeHoldIsFailure, waitingMessage, type LifeView } from '@/session/shared/core/sessions/session-life'
import { failureWords } from '@/components/failure/FailureLine'
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'

/** A failed or unknown row the host lets a person discard (it is settled: nothing sends it again). */
export function settledHostRow(view: LifeView | null | undefined, messageId: string): boolean {
  return !!view?.pending.items.some(row => row.messageId === messageId && row.discardable && (row.state === 'failed' || row.state === 'unknown'))
}

function deliveryReceipt(row: LifeView['pending']['items'][number], view: LifeView): NonNullable<PendingPrompt['delivery']> {
  if (row.state === 'unknown') return { state: 'unknown', retryable: row.resendable === true,
    error: row.failure ? failureWords(row.failure) : undefined }
  // A failed start is said once, by the session; what it holds stays queued (`rowDelivery`).
  if (lifeHoldIsFailure(view.hold) && view.awaitsPerson && (row.state === 'queued' || row.state === 'dispatching')) return { state: 'awaiting-choice' }
  if (row.state === 'failed') return { state: 'failed', retryable: row.resendable === true, error: failureWords(row.failure ?? '') }
  // The host settled it as taken by the agent: it waits for nothing more (`takenDelivery`), echoed or not.
  if (row.state === 'accepted') return { state: 'accepted' }
  return { state: 'receiving' }
}

/** Not in the conversation yet: the queue above the composer draws it. A message sent while the agent worked goes once
 * the turn before it has ended; a phone page (`tail`: its last turn) may still draw that turn running, and the message
 * stays in its queue until the page has the end, or it would land under the running turn and be pushed down a row when
 * the turn's end arrives (#2367). An inserted message belongs in the running turn and never waits for its end. What the
 * person's stop held waits there too (`waitingMessage`). */
export function waitingInQueue(view: LifeView | null | undefined, row: LifeView['pending']['items'][number], tail?: TranscriptTurn): boolean {
  if (view?.awaitsPerson) return false
  if (waitingMessage(row, view?.hold ?? null)) return true
  if (row.waits !== true) return false
  return row.state === 'dispatching' && !row.inserted && !!tail && !tail.outcome
    && !tail.items.some(item => item.kind === 'message' && item.role === 'user' && item._meta?.guguClientMessageId === row.messageId)
}

/** A settled receipt (failed or unknown, `endedDelivery`) sent before the first turn held, while older pages are unread,
 * waits for its page: drawn now at the tail, it would jump up into the history when that page arrives. A row still on its
 * way is drawn at the tail as ever: hidden, it would be gone until the person reads that page. */
function beforeHeldHistory(input: PendingPrompt, first: number | undefined): boolean {
  return endedDelivery(input) && input.sentAt !== undefined && first !== undefined && input.sentAt < first
}

/**
 * The host rows a page draws itself, on a host that does not draw them in its timeline (`hostEmitsInserts`): each one
 * while the host holds it, and no longer. One taken by the agent (`accepted`) is not drawn: its record has it, or will.
 * A message waiting in the queue above the composer is drawn there until it goes.
 */
export function hostRowPrompts(view: LifeView | null, turns: readonly TranscriptTurn[], starting?: PendingPrompt['starting'],
  hasOlder = false): PendingPrompt[] {
  if (!view) return []
  return view.pending.items.filter(row => !waitingInQueue(view, row)).flatMap(row => {
    const delivery = deliveryReceipt(row, view)
    if (delivery.state === 'accepted') return []
    const stopped = view.hold === 'user-stop' && row.state === 'queued'
    return [{ id: row.messageId, text: row.text, sentAt: row.sentAt, received: readDeliveryEnvelope(row.text) !== null,
      hostSequence: row.seq, held: true, ...(row.annotations?.length ? { annotations: row.annotations } : {}),
      starting, delivery, ...(stopped ? { stopped } : {}) }]
  }).filter(input => !hasOlder || !beforeHeldHistory(input, turns[0]?.startedAt)).sort((a, b) => (a.hostSequence ?? 0) - (b.hostSequence ?? 0))
}
