import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'

type HostPrompt = { id: string; text: string; clientMessageId?: string; queueEdit?: { draftText: string; originalDraftText: string } }

/** What of the timeline's queue the queue above the composer draws; another session's delivery is drawn in the
 * conversation. A phone host has no other list of what waits, so this person's sent messages are in it too; elsewhere one
 * waits as its host's row. */
export function phoneManualHostPrompts(prompts: readonly HostPrompt[], phoneHost: boolean): HostPrompt[] {
  return prompts.filter(prompt => !readDeliveryEnvelope(prompt.text) && (phoneHost || !prompt.clientMessageId))
}

/** Phone-hosted tasks expose the same custody identity in their timeline queue instead of a desktop LifeView. */
export function phoneWaitingReceipts(prompts: readonly HostPrompt[]) {
  return prompts.flatMap((prompt, seq) => prompt.clientMessageId && !readDeliveryEnvelope(prompt.text)
    ? [{ seq, messageId: prompt.clientMessageId, text: prompt.text, preview: prompt.text, kind: 'ordinary' as const, state: 'queued' as const, failure: null }] : [])
}
