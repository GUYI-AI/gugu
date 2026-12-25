import { useMemo } from 'react'
import { cachedMentionRender } from '../../lib/people/mentionRenderModel'
import type { InjectableMentionSpan } from '../../lib/mentionMdast'
import { useLocale } from '../../i18n/useLocale'
import type { MemberProfileCardModel } from '../MemberProfileCard'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { sendWords } from './messageAlbum'
import { parseQuotedContent } from './messageQuoteContent'
import { parseVoiceAttachmentContent } from '@gugu/core/shared/ui/voiceAttachmentModels'
import { parseWidgetMessage } from '@gugu/core/shared/ui/widgetModels'
import type { MessageMenuAbout } from './messageActionItems'

/** A caption has its own recipients. In a quoted reply only the sender's new words can address someone. */
export function messageWords(msg: MessageItem, album: readonly MessageItem[] | null) {
  // `stored`: what the row holds, a widget's in words. The menu has something to act on, and a report quotes it.
  const stored = msg.content_type === 'widget' ? parseWidgetMessage(msg.content)?.text ?? '[Widget]' : msg.content ?? ''
  if (msg.content_type === 'attachment') {
    const words = sendWords(album ?? [msg])
    const addressed = { ...(words?.row ?? msg), content: words?.caption ?? '' }
    // `said`, what a copy pastes: the person's words, never how the row is stored. A file sent without words has none.
    const said = parseVoiceAttachmentContent(msg.content)?.transcript ?? words?.caption ?? null
    return { addressed, hasWords: !!words, quotedReply: false, said, stored }
  }
  const text = msg.content_type === 'text'
  const reply = text && parseQuotedContent(msg.content ?? '')?.replyText
  return { addressed: reply ? { ...msg, content: reply } : msg, hasWords: text, quotedReply: !!reply, said: stored, stored }
}

/**
 * What a message menu's 复制 does. A picture's own menu copies the picture, and so does the message's menu of a picture
 * sent without words, which has nothing else to paste. Otherwise the words picked, else the message's. Undefined: no row.
 */
export function menuCopy(about: MessageMenuAbout, said: string | null, picked: string,
  { picture, ownPicture, paste }: { picture?: () => void; ownPicture: () => (() => void) | undefined; paste: (content: string) => void },
): ((content?: string) => void) | undefined {
  if (about === 'image' || about === 'image-only') return picture
  if (said === null && !picked) return ownPicture()
  return (content = picked || said!) => paste(content)
}

// @@@2017 019f64ea 二审终版 — 从路由真源 to_user_ids 构建一条消息的渲染模型(单重显示,每对象恰好一个可见表达):
//   content → 注入本次 nonce marker 后的正文(交给 Markdown);mentionMarker → 本次 nonce(components.a 据此判 mention);
//   fallbackLabels → 高亮不到的路由对象的兜底徽标。背书唯一真源 = to_user_ids;正文无法伪造 backed(nonce 不可预知)。
//   reply 被回复者由引用条表达(excludeIds 排除);whisper/DM 各有自己的标签 → 仅群聊非 whisper 计算。
export interface MentionRender {
  /** 注入 nonce marker 后要渲染的正文;非群/whisper → undefined(调用方用原始 content)。 */
  content: string | undefined
  /** 本次渲染的 nonce marker;非群/whisper → undefined(不识别任何 mention marker)。 */
  mentionMarker: string | undefined
  /** 兜底徽标名单。 */
  fallbackLabels: string[]
  selfSpans?: InjectableMentionSpan[]
}

export function useMentionRender(
  msg: Pick<MessageItem, 'to_user_ids' | 'is_whisper' | 'content' | 'reply_to_sender_user_id'>,
  isGroup: boolean,
  memberProfiles: Record<string, MemberProfileCardModel> | undefined,
  viewerId?: string,
): MentionRender {
  const { resolvedLocale: locale } = useLocale()
  return useMemo(() => {
    if (!isGroup || msg.is_whisper) return { content: undefined, mentionMarker: undefined, fallbackLabels: [] }
    const model = cachedMentionRender(msg.content ?? '', msg.to_user_ids, {
      nameOf: (id) => memberProfiles?.[id]?.displayName,
      aliasOf: (id) => memberProfiles?.[id]?.alias,
      excludeIds: msg.reply_to_sender_user_id ? [msg.reply_to_sender_user_id] : [],
      viewerId, locale,
    })
    return { content: model.content, mentionMarker: model.marker, fallbackLabels: model.fallbackLabels, selfSpans: model.selfSpans }
  }, [isGroup, msg.is_whisper, msg.to_user_ids, msg.content, msg.reply_to_sender_user_id, memberProfiles, viewerId, locale])
}
