import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'

type HostPrompt = { id: string; text: string; clientMessageId?: string; queueEdit?: { draftText: string; originalDraftText: string } }

/** A client identity means the host already received the message; it cannot become a composer draft again. */
export function phoneManualHostPrompts(prompts: readonly HostPrompt[]): HostPrompt[] {
  return prompts.filter(prompt => !prompt.clientMessageId && !readDeliveryEnvelope(prompt.text))
}

/** Phone-hosted tasks expose the same custody identity in their timeline queue instead of a desktop LifeView. */
export function phoneWaitingReceipts(prompts: readonly HostPrompt[]) {
  return prompts.flatMap((prompt, seq) => prompt.clientMessageId && !readDeliveryEnvelope(prompt.text)
    ? [{ seq, messageId: prompt.clientMessageId, text: prompt.text, preview: prompt.text, kind: 'ordinary' as const, state: 'queued' as const, failure: null }] : [])
}
