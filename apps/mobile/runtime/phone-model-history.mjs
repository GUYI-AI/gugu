import { DIRECT_TURN_HINT, isDeliveryEnvelope } from '../../../packages/core/src/local/agent/deliveryEnvelope.ts'

/**
 * What the model is told of a reply that was stopped. Pi leaves such a reply out of what it sends, so the message it
 * answered stood there unanswered and the next turn answered it too. Claude Code and Codex say it was stopped, on the
 * person's side of the conversation; so do the phones. The saved conversation is unchanged.
 */
export const STOPPED_NOTE = '[The reply to the message above was stopped before it was finished. Take that message up again only if the next one is about it.]'

const direct = { type: 'text', text: DIRECT_TURN_HINT }

/**
 * Both phones pass their history through this before every request (Pi's `transformContext`): what a chat or another
 * session sent says where it came from, so what the owner wrote here says it too. The saved conversation is unchanged.
 */
export async function modelHistory(messages, signal) {
  // A turn stopped inside a tool still comes here for its next request. Ended here, Pi saves it as stopped; ended in the request, as failed.
  signal?.throwIfAborted()
  return messages.flatMap((message) => {
    if (message.role === 'user' && !isDeliveryEnvelope(message.content.map((block) => block.text ?? '').join('\n'))) return [{ ...message, content: [...message.content, direct] }]
    if (message.role !== 'assistant' || message.stopReason !== 'aborted') return [message]
    // Tool calls in it never ran, and some providers refuse a call without its result. Those that ran are in earlier messages.
    const content = message.content.filter((block) => block.type === 'text' && block.text.trim())
    return [...(content.length ? [{ ...message, content, stopReason: 'stop' }] : []), { role: 'user', content: [{ type: 'text', text: STOPPED_NOTE }], timestamp: message.timestamp }]
  })
}
