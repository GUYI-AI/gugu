import { endedDelivery, heldSendStatus, type PendingPrompt } from '@session-chat/state/pending-prompt'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { rowDelivery, waitingMessage, type LifeView } from '@/session/shared/core/sessions/session-life'
import { failureWords } from '@/lib/failureWords'
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'

/** A failed or unknown row the host lets a person discard (it is settled: nothing sends it again). */
export function settledHostRow(view: LifeView | null | undefined, messageId: string): boolean {
  return !!view?.pending.items.some(row => row.messageId === messageId && row.discardable && (row.state === 'failed' || row.state === 'unknown'))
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
 * A message waiting in the queue above the composer is drawn there until it goes. `hostDraws`: the host draws its rows
 * itself; what is left to the page are those a turn of the history shows (`InHistory`), whose delivery that turn does not say.
 */
export function hostRowPrompts(view: LifeView | null, turns: readonly TranscriptTurn[], starting?: PendingPrompt['starting'],
  hasOlder = false, hostDraws = false): PendingPrompt[] {
  if (!view) return []
  return view.pending.items.filter(row => !waitingInQueue(view, row) && (!hostDraws || row.inHistory === 'shown')).flatMap(row => {
    if (row.state === 'accepted') return []
    const delivery = heldSendStatus(rowDelivery(row, view.hold), failureWords)
    const stopped = view.hold === 'user-stop' && row.state === 'queued'
    return [{ id: row.messageId, text: row.text, sentAt: row.sentAt, received: readDeliveryEnvelope(row.text) !== null,
      hostSequence: row.seq, held: true, ...(row.annotations?.length ? { annotations: row.annotations } : {}),
      starting, delivery, ...(stopped ? { stopped } : {}), ...(row.inHistory ? { inHistory: row.inHistory } : {}) }]
  }).filter(input => !hasOlder || input.inHistory || !beforeHeldHistory(input, turns[0]?.startedAt)).sort((a, b) => (a.hostSequence ?? 0) - (b.hostSequence ?? 0))
}
