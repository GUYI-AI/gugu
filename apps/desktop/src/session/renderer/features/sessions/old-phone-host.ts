import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'
import type { LifeView } from '@shared/core/sessions/session-life'

// Everything a page does for a phone that has not updated, and nothing else.
//
// @@@old-phone-exception - The repository keeps no compatibility branch for older clients (CLAUDE.md). This one is an
// exception, asked for in the review of gugu#6803: a phone on an earlier build must be no worse off than before it.
// Delete this file and its two uses once no supported phone build lacks `sessions.lifeView`.

/** The answer of a host without the life view read: it has no view to give, which is not a failed read. */
export function hostHasNoLifeView(error: unknown): boolean {
  return (error as { code?: unknown }).code === 'unknown_method'
}

/**
 * The queue of an earlier phone build also lists what others sent it, in the words they travel in. Those are received
 * messages, ❌ the person's to send, edit or delete: the conversation draws them (`deliveries`). A current phone's queue
 * holds only the person's own (a delivery neither waits nor is held there), so none of its rows is taken out.
 */
export function oldPhoneQueue<T extends { id: string; text: string }>(sessionId: string, phoneHost: boolean, prompts: T[]):
{ queued: T[]; deliveries: LifeView | null } {
  if (!phoneHost) return { queued: prompts, deliveries: null }
  const items = prompts.flatMap((input, seq) => readDeliveryEnvelope(input.text)
    ? [{ seq, messageId: input.id, text: input.text, preview: input.text, kind: 'session-direct' as const, state: 'queued' as const, failure: null }] : [])
  return {
    queued: prompts.filter(input => !readDeliveryEnvelope(input.text)),
    deliveries: { sessionId, version: 0, kind: 'ready', stage: null, hold: null, failure: null, lastExit: null, nativeSession: null,
      pending: { count: items.length, items } },
  }
}
