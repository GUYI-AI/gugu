import { subscribeSet } from '@gugu/core/shared/subscribeSet';
type DeviceHide = { accountId: string; messageId: string }
type Listener = (chatId: string, seq: number | undefined, local?: DeviceHide) => void
const listeners = new Set<Listener>()

/**
 * @@@message-gone — a message of this conversation may no longer show as it did, so a surface that shows it elsewhere
 * (a quote, a preview card's prompt) reads it again:
 * - the list channels, which every member is on whether the conversation is open or not (delivery contract §3): a main
 *   stream message deleted or recalled is a `row` with its seq (the group's head channel, my user: channel for a direct
 *   conversation or a whisper); a row with no seq (a message deleted for me only, a rename) names no message: all of
 *   that conversation's are read again;
 * - an open conversation's channel (chat:<id>): any message of it deleted or recalled, a thread reply too;
 * - hiding a message on this device names its account and id, including when no server event exists.
 * A thread reply of a conversation not open is on neither: it is read when shown again.
 */
export function subscribeMessageGone(listener: Listener): () => void {
  return subscribeSet(listeners, listener);
}

export function announceMessageGone(chatId: string, seq: number | undefined, local?: DeviceHide): void {
  for (const listener of listeners) listener(chatId, seq, local)
}
