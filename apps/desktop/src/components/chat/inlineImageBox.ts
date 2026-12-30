import type { CSSProperties } from 'react'

/** 与 .chat-inline-image 的上限一致:按宽高先留出画出来的那么大。 */
const INLINE_MAX = 280

function fitInline(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, INLINE_MAX / width, INLINE_MAX / height)
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

/**
 * Sending, loading and decoded pixels keep the same fitted box, including narrow columns: an attached picture's
 * (MediaAttachmentBubble) and a picture in a message's words (MarkdownPicture) alike.
 */
export function inlineImageStyle(size?: { width: number; height: number }): CSSProperties | undefined {
  if (!size) return undefined
  const fitted = fitInline(size.width, size.height)
  return { width: fitted.width, height: 'auto', aspectRatio: `${fitted.width} / ${fitted.height}`, maxWidth: 'min(100%, calc(100cqw - var(--gg-msg-actions-w, 0px) - var(--gg-bubble-inset, 24px)))' }
}
