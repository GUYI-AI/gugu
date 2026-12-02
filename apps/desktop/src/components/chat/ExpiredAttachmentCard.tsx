import { useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import { parseAttachmentContent } from '@gugu/core/shared/ui/attachmentModels'
import { attachmentMetadata, localAttachmentCopy } from '../../lib/attachmentBytes'
import { attachmentState } from '../../lib/attachmentState'
import { chatService } from '../../lib/chat'
import { useAuth } from '../../store/auth'
import { useChatStore } from '../../store/chatContext'
import { useToast } from '../toastContext'
import { Button } from '../ui/Button'
import { FileAttachmentCard } from './FileAttachmentCard'

async function readExpiredAttachment(messageId: string, userId: string, t: TFunction<'messaging'>) {
  const original = await chatService.getMessageById(messageId, userId)
  if (!original || original.sender_user_id !== userId || original.retracted_at) throw new Error(t('attachmentView.fileGone'))
  const attachment = parseAttachmentContent(original.content, original)
  if (!attachment) throw new Error(t('attachmentView.fileGone'))
  const status = await attachmentMetadata(attachment.source)
  if (status.status !== 'expired') throw new Error(t('attachmentView.fileUnavailable'))
  return { original, attachment, sha256: status.sha256 }
}

/** Re-upload is an ordinary new send, with the original message's audience and thread. `children`: shown instead of the card (an image's preview). */
export function ExpiredAttachmentCard({ meta, messageId, isMine, children }: { meta: ParsedAttachment; messageId: string; isMine: boolean; children?: ReactNode }) {
  const { t } = useTranslation('messaging')
  const { user } = useAuth()
  const { sendAttachmentsToChat } = useChatStore('sendAttachmentsToChat')
  const { toast } = useToast()
  const [busy, setBusy] = useState(false)
  const [needsOriginal, setNeedsOriginal] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const reupload = async (picked?: File) => {
    if (!user || busy) return
    setBusy(true)
    try {
      const { original, attachment, sha256 } = await readExpiredAttachment(messageId, user.id, t)
      const local = picked ?? await localAttachmentCopy(sha256)
      if (!local) { setNeedsOriginal(true); return }
      await sendAttachmentsToChat(original.chat_id, [new File([local], attachment.fileName, { type: attachment.mimeType })], { toUserIds: original.to_user_ids, isWhisper: original.is_whisper,
        threadRootId: original.thread_root_id ?? (original.is_thread_root ? original.id : null) })
      await attachmentState.refresh()
    } catch (error) {
      toast(error instanceof Error ? error.message : t('attachmentView.fileUnavailable'), 'error')
    } finally { setBusy(false) }
  }
  return <div>
    {children || <FileAttachmentCard file={meta} isMine={isMine} details={t('attachmentView.fileExpired')} onOpen={() => undefined} />}
    {isMine && meta.source.kind !== 'attachment' && <>
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => needsOriginal ? picker.current?.click() : void reupload()}>{t(needsOriginal ? 'attachmentView.selectOriginal' : 'attachmentView.reupload')}</Button>
      <input ref={picker} type="file" hidden aria-label={t('attachmentView.selectOriginal')} onChange={(event) => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (file) void reupload(file)
      }} />
    </>}
  </div>
}
