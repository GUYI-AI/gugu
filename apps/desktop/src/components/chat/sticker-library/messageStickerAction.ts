import type { ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { mayCopyChatSticker, stickerSourceIsEligible } from '@/lib/stickers/stickerLibraryModels'

export type MessageStickerSource = {
  message: Pick<MessageItem, 'id' | 'chat_id' | 'seq' | 'retracted_at' | 'is_whisper' | 'thread_root_id' | 'unreadable'>
  media: ParsedAttachment | null
  streaming: boolean
}

export function messageStickerAction(userId: string | undefined, source?: MessageStickerSource) {
  if (!userId || !source) return
  const { message, media, streaming } = source
  if (!media || !mayCopyChatSticker(message, streaming) || !stickerSourceIsEligible(media)) return
  return () => { void import('./saveMessageSticker').then(({ saveMessageSticker }) =>
    saveMessageSticker(userId, { messageId: message.id, chatId: message.chat_id }, media)) }
}
