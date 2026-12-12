import type { CSSProperties } from 'react'
import { graphemes } from '@shared/core/search'
import { isRenderableImage } from '@gugu/core/shared/imageMime.mjs'
import { parseAttachmentContent, type ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import type { MessageItem } from '@gugu/core/shared/types/chat'

/** The marker does not turn non-images, old attachments, or unreadable messages into stickers. */
export function isStickerImage(message: MessageItem, parsed?: ParsedAttachment | null): boolean {
  if (message.is_sticker !== true || message.content_type !== 'attachment' || message.retracted_at || message.unreadable || message.annotations?.length) return false
  const image = parsed === undefined ? parseAttachmentContent(message.content, message) : parsed
  return !!image && isRenderableImage(image.fileName, image.mimeType)
}

const emojiComponent = /^(?:(?=\p{Emoji})\p{Extended_Pictographic}\uFE0F?|\p{Emoji_Modifier_Base}\uFE0F?\p{Emoji_Modifier})$/u
const standaloneEmoji = /\p{Emoji_Presentation}|\uFE0F/u
const emojiKeycapOrFlag = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|🏴[\u{E0061}-\u{E007A}]{2,}\u{E007F})$/u

function singleMessageEmoji(msg: MessageItem): string | undefined {
  if (msg.content_type !== 'text') return
  const emoji = msg.content?.trim() ?? ''
  if (!/^\p{Emoji}/u.test(emoji) || graphemes.segment(emoji).containing(0)?.segment !== emoji) return
  if ([msg.unreadable, msg.retracted_at, msg.local_agent_card, msg.reply_to_message_id, msg.to_user_ids?.length,
    msg.is_whisper, msg.annotations?.length, msg.file_item_id, msg.file_blob_id, msg.file_metadata, msg.session_file].some(Boolean)) return
  if (emojiKeycapOrFlag.test(emoji)) return emoji
  const components = emoji.split('\u200D')
  return (components.length > 1 || standaloneEmoji.test(emoji)) && components.every(part => emojiComponent.test(part)) ? emoji : undefined
}

/** Plain emoji text and sticker images share the same outer bubble and timestamp treatment. */
export function messageExpression(message: MessageItem, parsed: ParsedAttachment | null, groupedFiles: boolean, streaming = false) {
  const sticker = !groupedFiles && isStickerImage(message, parsed)
  const emoji = groupedFiles || streaming ? undefined : singleMessageEmoji(message)
  return { emoji, sticker, bubbleless: sticker || !!emoji }
}

/** Pending and ready use the same small square, independent of image dimensions or caption. */
export const stickerImageBox: CSSProperties = {
  width: 'min(104px, calc(100cqw - var(--gg-msg-actions-w, 0px)))',
  height: 'auto',
  maxWidth: 'none', // Its inline-size already has the same column cap while loading and after decode.
  boxSizing: 'border-box',
  aspectRatio: '1',
}
