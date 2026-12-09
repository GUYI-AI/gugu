import type { CSSProperties } from 'react'
import { isRenderableImage } from '@gugu/core/shared/imageMime.mjs'
import { parseAttachmentContent, type ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import type { MessageItem } from '@gugu/core/shared/types/chat'

/** The marker does not turn non-images, old attachments, or unreadable messages into stickers. */
export function isStickerImage(message: MessageItem, parsed?: ParsedAttachment | null): boolean {
  if (message.is_sticker !== true || message.content_type !== 'attachment' || message.retracted_at || message.unreadable) return false
  const image = parsed === undefined ? parseAttachmentContent(message.content, message) : parsed
  return !!image && isRenderableImage(image.fileName, image.mimeType)
}

/** Pending and ready use the same small square, independent of image dimensions or caption. */
export const stickerImageBox: CSSProperties = {
  width: 'min(104px, calc(100cqw - var(--gg-msg-actions-w, 0px)))',
  height: 'auto',
  maxWidth: 'none', // Its inline-size already has the same column cap while loading and after decode.
  boxSizing: 'border-box',
  aspectRatio: '1',
}
