type Listener = (chatId: string, seq: number) => void
const listeners = new Set<Listener>()

/**
 * @@@message-gone — a main-stream message deleted or recalled, as the list channels say it to every member whether its
 * conversation is open or not (a `row` with its seq: the group's head channel, my user: channel for a direct
 * conversation or a whisper; delivery contract §3). A surface that shows that message elsewhere (a quote, a preview
 * card's prompt) reads it again. A thread reply is not on the list channels: only its open conversation's channel.
 */
export function subscribeMessageGone(listener: Listener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function announceMessageGone(chatId: string, seq: number): void {
  for (const listener of listeners) listener(chatId, seq)
}
