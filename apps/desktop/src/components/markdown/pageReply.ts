import type { MessageItem } from '@gugu/core/shared/types/chat'
import { messageFailureNotice } from '@/lib/messageFailureNotice'
import { messageForUser } from '@/lib/userFacingError'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import type { ChatContextValue } from '../../store/chatContext'

/** What a page in a chat message asked to send: the reader's quote reply to it, which wakes its author. */
export function sendPageReply(send: ChatContextValue['sendMessageToChat'], message: MessageItem, text: string): void {
  // A reply to a private message stays between the same two.
  const privately = message.is_whisper
    ? { isWhisper: true, toUserIds: (message.is_mine ? message.to_user_ids ?? [] : [message.sender_user_id]).filter(id => id !== null) } : {}
  void send(message.chat_id, text, { replyToMessageId: message.id, ...privately }).catch((error: unknown) => {
    messageFailureNotice(['im', 'page-reply', message.chat_id, crypto.randomUUID()]).begin()
      .failed({ title: translateSessionMessage('acpFailure.sendMessage'), description: messageForUser(error), variant: 'destructive' })
  })
}
