import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'
import type { LifeView } from '@/session/shared/core/sessions/session-life'

// A phone that has not updated gives no life view, and its timeline's queue also lists what others sent it, in the words
// they travel in. Those are received messages, ❌ the person's to send, edit or delete: the conversation draws them.

export function ownQueuedPrompts<T extends { text: string }>(prompts: readonly T[]): T[] {
  return prompts.filter(prompt => !readDeliveryEnvelope(prompt.text))
}

export function queuedDeliveryView(sessionId: string, prompts: readonly { id: string; text: string }[]): LifeView {
  const items = prompts.flatMap((input, seq) => readDeliveryEnvelope(input.text)
    ? [{ seq, messageId: input.id, text: input.text, preview: input.text, kind: 'session-direct' as const, state: 'queued' as const, failure: null }] : [])
  return { sessionId, version: 0, kind: 'ready', stage: null, hold: null, failure: null, lastExit: null, nativeSession: null,
    pending: { count: items.length, items } }
}
