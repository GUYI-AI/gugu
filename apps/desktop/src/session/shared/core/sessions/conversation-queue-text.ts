import { readDeliveryEnvelope, renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';

/**
 * The queue above the composer shows a waiting message's words. The owner's private-chat message waits there as its
 * whole envelope, so its words are the envelope's body. This reads the stored text only to show and edit it; when a row
 * goes is decided from the row's source (DELIVERY_POLICY), never from here.
 */
function ownWordsInEnvelope(text: string): boolean {
  const parts = readDeliveryEnvelope(text)?.segments;
  return !!parts?.length && parts.every(({ facts }) => facts?.route === 'chat' && facts.fromType === 'human' && facts.chatKind === 'dm');
}

/** Queue UI edits the person's words while the runtime retains delivery provenance and reply routing. */
export function conversationQueueText(text: string): string {
  return ownWordsInEnvelope(text) ? readDeliveryEnvelope(text)!.body : text;
}

export function editedConversationQueueText(original: string, text: string): string {
  if (!ownWordsInEnvelope(original)) return text;
  const parts = readDeliveryEnvelope(original)!.segments;
  if (parts.length !== 1 || !parts[0].facts) throw new Error('A batched delivery cannot be edited as one message');
  const facts = parts[0].facts;
  if (!facts.fromId || !facts.messageId || !facts.at || facts.chatKind !== 'dm') throw new Error('Delivery provenance is incomplete');
  if (facts.listenMode !== null && facts.listenMode !== 'active' && facts.listenMode !== 'passive') throw new Error('Delivery listen mode is invalid');
  return renderDeliveryEnvelope({
    route: 'chat', from: facts.from, fromId: facts.fromId, fromType: 'human',
    chat: facts.chat, chatKind: facts.chatKind, messageId: facts.messageId, at: facts.at,
    sourceLink: facts.sourceLink, replyTo: facts.replyTo, thread: facts.thread,
    whisperTo: facts.whisperTo, viaApp: facts.viaApp, listenMode: facts.listenMode,
    threadContext: facts.threadContext, messageContext: facts.messageContext, content: text,
  });
}
