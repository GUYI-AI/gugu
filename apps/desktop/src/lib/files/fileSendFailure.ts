import { parseAttachmentContent } from '@gugu/core/shared/ui/attachmentModels'
import type { OutboxRecord } from '../imRepository'
import { messageFailureNotice } from '../messageFailureNotice'
import { fileLimitNotice } from './fileLimitNotice'

/** File admission can fail after the composer has handed the send to the outbox.
 * Listen to transitions here, never to a restored row being painted again. */
export function fileSendFailures() {
  const visible = new Map<string, () => void>()
  const clear = (id: string) => {
    visible.get(id)?.()
    visible.delete(id)
  }
  return {
    clear,
    dispose() { for (const id of visible.keys()) clear(id) },
    update(record: OutboxRecord) {
      const { clientMessageId: id, chatId, senderUserId, payload } = record
      if (record.state !== 'failed') return clear(id)
      if (payload.contentType !== 'attachment') return
      const file = parseAttachmentContent(payload.content)
      if (!file) return
      const notice = fileLimitNotice('send', file.fileName, record.lastError)
      if (!notice) return
      const owner = messageFailureNotice(['im', senderUserId, chatId, id])
      const forget = () => { visible.delete(id) }
      visible.set(id, owner.discard)
      owner.begin().failed({ ...notice, onDismiss: forget, onAutoClose: forget })
    },
  }
}
