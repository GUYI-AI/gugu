import { chatDisplayName } from '@/session/renderer/lib/chat/chat-name'
import { openLinkTarget, OpenSuperseded } from '../guguLinks'
import { followMessageLink } from './followMessageLink'
import { chatService } from '../chat'
import { getCurrentAuthUserId } from '../supabase'
import { parseAttachmentContent, type ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { parseGuguLink } from '@gugu/core/shared/ui/guguLink'
import { notify } from '../notices'
import { platform } from '../../platform'
import { messageForUser } from '../userFacingError'
import { parseSentAttachmentLink } from '@gugu/session-core/session-record/send-receipt'
import type { SessionClickPlace } from '@shared/extensions/host-actions'

/**
 * Sent-file receipts can name a message before its folder-file pointer is in the local IM window. `page`: the agent's
 * session page the transcript is drawn on — a folder file's link opens beside that page (`SessionClickPlace`), in the
 * folder its own chat shows, ❌ its group brought up in place of the page.
 */
export function followConversationLink(href: string, page?: SessionClickPlace | null): boolean {
  const target = parseSentAttachmentLink(href)
  if (!target) {
    const file = page ? parseGuguLink(href) : null
    if (file?.kind !== 'file') return followMessageLink(href)
    void openLinkTarget(file, { from: page! }).catch(error => { if (!(error instanceof OpenSuperseded)) notify({ tier: 'error', title: messageForUser(error) }) })
    return true
  }
  void openMessageAttachment(target.messageId, target.chatId).catch(error => { if (!(error instanceof OpenSuperseded)) notify({ tier: 'error', title: messageForUser(error) }) })
  return true
}

/** Open a message's file its card already holds (an agent's send in its task timeline, read as that agent). */
export function openMessageFile(file: ParsedAttachment, message: MessageItem): void {
  void openParsedFile(file, message).catch(error => { if (!(error instanceof OpenSuperseded)) notify({ tier: 'error', title: messageForUser(error) }) })
}

async function openMessageAttachment(messageId: string, chatId?: string): Promise<void> {
  const userId = await getCurrentAuthUserId()
  const message = userId ? await chatService.getMessageById(messageId, userId) : null
  const file = message && parseAttachmentContent(message.content, message)
  if (!message || !file || message.retracted_at || (chatId && message.chat_id !== chatId)) throw new Error('File reference is unavailable')
  await openParsedFile(file, message)
}

async function openParsedFile(file: ParsedAttachment, message: MessageItem): Promise<void> {
  if (file.kind === 'image') {
    const { openAttachmentImage } = await import('../attachmentBytes')
    openAttachmentImage(file.source, file.fileName)
  } else if (file.source.kind === 'item') {
    await openLinkTarget({ kind: 'file', itemId: file.source.itemId }, { message, fileName: file.fileName })
  } else if (platform.capabilities.externalFileOpen) {
    const { openAttachmentInSystemApp } = await import('../attachmentBytes')
    await openAttachmentInSystemApp(file.source, file.fileName, chatDisplayName(message.chat_id))
  } else {
    // No system-open on this host (iOS): save the file, as the preview's Download does.
    const { downloadAttachment } = await import('../attachmentBytes')
    await downloadAttachment(file.source, file.fileName)
  }
}
