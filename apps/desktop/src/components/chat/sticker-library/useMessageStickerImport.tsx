import type { ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import { stickerSourceIsEligible, type ChatStickerAnchor } from '@/lib/stickers/stickerLibraryModels'

export function useMessageStickerImport(userId: string | undefined, anchor: ChatStickerAnchor, media: ParsedAttachment | null, canSave: boolean) {
  return { onSaveSticker: canSave && userId && media && stickerSourceIsEligible(media)
    ? () => { void import('./saveMessageSticker').then(({ saveMessageSticker }) => saveMessageSticker(userId, anchor, media)) } : undefined }
}
