import { useContext } from 'react'
import { useTranslation } from 'react-i18next'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { resolveOrLoud } from '@gugu/core/shared/resolveOrLoud'
import type { MemberProfileCardModel } from '../MemberProfileCard'
import { composerCardCopy } from '../../lib/composerCardCopy'
import { partialQuotedContent } from './messageQuoteContent'
import { MessageQuoteSourceContext, useQuotedSystemNoticeText } from './messageQuoteSource'
import { OneLineQuote } from './OneLineQuote'
import { ComposerCardMark } from './ComposerCardView'
import { quoteLineText } from './quoteLineText'
import { shownMemberName } from '../../lib/memberFallbackName'
import { shownAs } from '../../lib/contactDisplayName'

/** 被引那条是谁说的;说话的身份已移除时照样写名字,带「（已移除）」(#4028)。 */
function quotedSenderName(msg: MessageItem, senderId: string | null | undefined, memberProfiles: Record<string, MemberProfileCardModel> | undefined): string | null {
  if (!senderId) return null
  const sender = memberProfiles?.[senderId]
  return shownMemberName(shownAs(resolveOrLoud(sender?.displayName, `reply sender ${msg.reply_to_message_id ?? msg.id}`), sender?.alias), sender?.removedAt)
}

/**
 * The message a bubble replies to, in one line at the top of that bubble (OneLineQuote `inline`): who said it and what,
 * in group and direct chats alike; pressing it goes to that message. A quoted Agent card (gugu-dev#181) is named by its
 * card head (「新建 Agent」), led by its mark, where a sender would be. The words are quoteLineText's (@@@quote-line-text).
 */
export function MessageQuote({ msg, quoterIsAgent, memberProfiles, onShowMessage }: {
  msg: MessageItem
  /** The reply is an Agent's: a card it quotes is its own, marked with its harness. */
  quoterIsAgent: boolean
  memberProfiles?: Record<string, MemberProfileCardModel>
  onShowMessage?: (id: string) => void
}) {
  const { t } = useTranslation('messaging')
  const noticeText = useQuotedSystemNoticeText(msg)
  const target = msg.reply_to_message_id
  const loaded = useContext(MessageQuoteSourceContext).get(target ?? '')
  const source = loaded && loaded.chat_id === msg.chat_id ? loaded : undefined
  // A retracted original reads as gone once loaded. Before it loads the line comes from the server's reply preview,
  // which carries no words for it only after migration 20261219182500_close_message_retraction (that turns retracted
  // rows into deleted ones, which the preview skips); the same line before and after loading depends on it.
  // The loaded original says who and what; the server's preview stands in until it is loaded. A quoted whisper has no
  // preview: the live row is one for the whole conversation, so the server leaves a whisper's words out of it.
  const quotedSenderId = source ? source.sender_user_id : msg.reply_to_sender_user_id
  const blocked = msg.reply_blocked || source?.blocked
  const { card, text } = quoteLineText(t, { id: target ?? '', content: source ? source.content : msg.reply_to_content, gone: !!source?.retracted_at, blocked },
    blocked ? null : noticeText ?? partialQuotedContent(msg)?.quoteText)
  const sender = card ? t(composerCardCopy[card].head) : quotedSenderName(msg, quotedSenderId, memberProfiles)
  // @@@bubble-quote-width - the line is as wide as its words, never wider than the reply under it (one-line-quote.css).
  return <div className="gg-bubble-quote">
    <OneLineQuote variant="inline" mine={msg.is_mine} testId="message-reply-quote"
      lead={card && <ComposerCardMark type={card} agentUserId={quoterIsAgent ? msg.sender_user_id : null} size={12} />}
      sender={sender} senderPrivate={!card && !!memberProfiles?.[quotedSenderId ?? '']?.alias} text={text}
      label={t('message.showQuoted')} onOpen={onShowMessage && target ? () => onShowMessage(target) : undefined} />
  </div>
}
