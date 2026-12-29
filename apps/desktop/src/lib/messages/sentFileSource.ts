import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { AttachmentSource } from '@gugu/core/shared/ui/attachmentModels'

const waiting = new Map<string, { resolve(source: AttachmentSource): void; reject(error: Error): void }[]>()
/** Settled before its row on screen stopped saying it was sending (the outbox answers, then replaces the row): kept until read. */
const settled = new Map<string, AttachmentSource>()

/**
 * Where a file this device is still sending is read once it is sent: its committed message's folder item, or — a whisper,
 * kept out of the folder — the message itself. A row still sending has neither yet, so its card's click waits here rather
 * than opening some other way. Settled by the outbox: the committed row, or the send failing or discarded (rejected:
 * nothing opens).
 */
export function sentFileSource(messageId: string): Promise<AttachmentSource> {
  const source = settled.get(messageId)
  if (source) {
    settled.delete(messageId)
    return Promise.resolve(source)
  }
  return new Promise((resolve, reject) => waiting.set(messageId, [...(waiting.get(messageId) ?? []), { resolve, reject }]))
}

/** The outbox's answer for a send: its committed row, or null when it failed or was discarded. */
export function settleSentFileSource(messageId: string, committed: Pick<MessageItem, 'id' | 'file_item_id'> | null): void {
  const source: AttachmentSource | null = !committed ? null
    : committed.file_item_id ? { kind: 'item', itemId: committed.file_item_id } : { kind: 'message', messageId: committed.id }
  const waiters = waiting.get(messageId)
  waiting.delete(messageId)
  if (!waiters) {
    // Only a commit is final: a failed send may be sent again, and its card's next click waits for that.
    if (source) settled.set(messageId, source)
    return
  }
  for (const waiter of waiters) {
    if (source) waiter.resolve(source)
    else waiter.reject(new Error('The file was not sent'))
  }
}
