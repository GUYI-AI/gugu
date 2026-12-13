import type { MessageItem } from '@gugu/core/shared/types/chat'

type Waiter = { resolve(itemId: string): void; reject(error: Error): void }
const waiting = new Map<string, Waiter[]>()
/** Settled before its row on screen stopped saying it was sending (the outbox answers, then replaces the row): kept until read. */
const settled = new Map<string, string | Error>()

/**
 * The folder item a file this device is still sending becomes: its committed message's `file_item_id`. A chat file opens
 * in the App that claims it, found by its item (`openLinkTarget`), and a row still sending has none yet — its card's
 * click waits here rather than opening some other way. Settled by the outbox: the committed row, or the send failing or
 * discarded (rejected: nothing opens).
 */
export function sendingFileItem(messageId: string): Promise<string> {
  const answer = settled.get(messageId)
  if (answer !== undefined) {
    settled.delete(messageId)
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)
  }
  return new Promise((resolve, reject) => waiting.set(messageId, [...(waiting.get(messageId) ?? []), { resolve, reject }]))
}

/** The outbox's answer for a send: its committed row, or null when it failed or was discarded. */
export function settleSendingFileItem(messageId: string, committed: Pick<MessageItem, 'file_item_id'> | null): void {
  const answer = committed?.file_item_id ?? new Error(committed ? 'The sent message names no folder file' : 'The file was not sent')
  const waiters = waiting.get(messageId)
  waiting.delete(messageId)
  if (!waiters) {
    // Only a commit is final: a failed send may be sent again, and its card's next click waits for that.
    if (committed) settled.set(messageId, answer)
    return
  }
  for (const waiter of waiters) {
    if (answer instanceof Error) waiter.reject(answer)
    else waiter.resolve(answer)
  }
}
