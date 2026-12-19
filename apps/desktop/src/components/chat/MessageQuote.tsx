import { useContext } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { resolveOrLoud } from '@gugu/core/shared/resolveOrLoud'
import { widgetMessagePreview } from '@gugu/core/shared/ui/widgetModels'
import { messageFileRefOf, parseAttachmentContent } from '@gugu/core/shared/ui/attachmentModels'
import { parseVoiceAttachmentContent } from '@gugu/core/shared/ui/voiceAttachmentModels'
import { quotedContentView } from './quotedContent'
import type { MemberProfileCardModel } from '../MemberProfileCard'
import { composerCardCopy } from '../../lib/composerCardCopy'
import { partialQuotedContent } from './messageQuoteContent'
import { markdownPlainText } from '../../lib/messages/markdownPlainText'
import { quoteSummary } from './quoteSummary'
import { MessageQuoteSourceContext, useQuotedSystemNoticeText } from './messageQuoteSource'
import { OneLineQuote } from './OneLineQuote'
import { shownMemberName } from '../../lib/memberFallbackName'

/** 被引那条是谁说的;说话的身份已移除时照样写名字,带「（已移除）」(#4028)。 */
function quotedSenderName(msg: MessageItem, memberProfiles: Record<string, MemberProfileCardModel> | undefined): string | null {
  if (!msg.reply_to_sender_user_id) return null
  const sender = memberProfiles?.[msg.reply_to_sender_user_id]
  return shownMemberName(resolveOrLoud(sender?.displayName, `reply sender ${msg.reply_to_message_id ?? msg.id}`), sender?.removedAt)
}

/**
 * The quoted words in one line, never empty after the sender's name: a retracted or vanished message says so, a file
 * or a voice message is named by its kind, and a message that is only a code block shows its first line of code.
 */
function quotedWords(t: TFunction<'messaging'>, words: string, quoted: { id: string; content: string | null | undefined; retracted: boolean }): string {
  const raw = quoted.content
  if (quoted.retracted) return t('quoteLine.retracted')
  if (!raw?.trim()) return t('quoteLine.gone')
  if (parseVoiceAttachmentContent(raw)) return t('quoteLine.voice')
  // The quoted file is the quoted message's own: the copy in the reply names it, the message is where it lives.
  const file = parseAttachmentContent(raw, messageFileRefOf({ id: quoted.id }))
  if (file) return file.kind === 'image' ? t('quoteLine.image') : t('quoteLine.file', { name: file.fileName })
  const plain = markdownPlainText(words) || words.split('\n').find(line => line.trim() && !line.trimStart().startsWith('```'))?.trim() || ''
  // Lines joined into one: Chinese takes no space where a line break was, between two CJK characters or their punctuation.
  return plain ? quoteSummary(plain.replace(CJK_GAP, '')) : t('quoteLine.gone')
}
const CJK_GAP = /(?<=[\u3000-\u303f\u3400-\u9fff\uff00-\uffef])\s+(?=[\u3000-\u303f\u3400-\u9fff\uff00-\uffef])/g

/**
 * The message a bubble replies to, in one line at the top of that bubble (OneLineQuote `inline`): who said it and what,
 * in group and direct chats alike; pressing it goes to that message. A quoted Agent card (gugu-dev#181) is named by its
 * card head (「新建 Agent」) where a sender would be.
 */
export function MessageQuote({ msg, memberProfiles, onShowMessage }: {
  msg: MessageItem
  memberProfiles?: Record<string, MemberProfileCardModel>
  onShowMessage?: (id: string) => void
}) {
  const { t } = useTranslation('messaging')
  const noticeText = useQuotedSystemNoticeText(msg)
  const source = useContext(MessageQuoteSourceContext).get(msg.reply_to_message_id ?? '')
  const { card, text } = quotedContentView(noticeText ?? partialQuotedContent(msg)?.quoteText ?? widgetMessagePreview(msg.reply_to_content) ?? msg.reply_to_content)
  const target = msg.reply_to_message_id
  return <OneLineQuote variant="inline" mine={msg.is_mine} testId="message-reply-quote"
    sender={card ? t(composerCardCopy[card.type].head) : quotedSenderName(msg, memberProfiles)} text={quotedWords(t, text, { id: msg.reply_to_message_id ?? '', content: msg.reply_to_content, retracted: !!source?.retracted_at })}
    label={t('message.showQuoted')} onOpen={onShowMessage && target ? () => onShowMessage(target) : undefined} />
}
