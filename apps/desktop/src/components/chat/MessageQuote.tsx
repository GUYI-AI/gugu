import type { MouseEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { resolveOrLoud } from '@gugu/core/shared/resolveOrLoud'
import { widgetMessagePreview } from '@gugu/core/shared/ui/widgetModels'
import { quotedContentView } from './quotedContent'
import { Reply } from '@/lib/icons'
import type { MemberProfileCardModel } from '../MemberProfileCard'
import { ComposerCardHead } from './ComposerCardView'
import { partialQuotedContent } from './messageQuoteContent'
import { quoteSummary } from './quoteSummary'
import { ChatReplyQuote, type ReplyQuoteDisclosure } from './ChatReplyQuote'
import { useQuotedSystemNoticeText } from './messageQuoteSource'
import { MessageQuoteFrame } from './MessageQuoteFrame'
import { shownMemberName } from '../../lib/memberFallbackName'

/** 被引那条是谁说的;说话的身份已移除时照样写名字,带「（已移除）」(#4028)。 */
function quotedSenderName(msg: MessageItem, memberProfiles: Record<string, MemberProfileCardModel> | undefined): string | null {
  if (!msg.reply_to_sender_user_id) return null
  const sender = memberProfiles?.[msg.reply_to_sender_user_id]
  return shownMemberName(resolveOrLoud(sender?.displayName, `reply sender ${msg.reply_to_message_id ?? msg.id}`), sender?.removedAt)
}

/**
 * 气泡里引的那一条:谁说的 + 原话,点一下跳到被引用的消息。
 * 引的是一张 Agent 卡(gugu-dev#181):第一行是卡头「✳ 新建 Agent」(谁的卡不用说,卡上有),第二行是原话。
 */
export function MessageQuote({ msg, quoterIsAgent, memberProfiles, onShowMessage, disclosure }: {
  msg: MessageItem
  disclosure?: ReplyQuoteDisclosure
  onShowMessage?: (id: string) => void
  /** 引卡的是 agent(它回群时引自己那张卡):卡头画它的标。 */
  quoterIsAgent: boolean
  memberProfiles?: Record<string, MemberProfileCardModel>
}) {
  const noticeText = useQuotedSystemNoticeText(msg)
  const { card: quotedCard, text: quotedText } = quotedContentView(noticeText ?? partialQuotedContent(msg)?.quoteText ?? widgetMessagePreview(msg.reply_to_content) ?? msg.reply_to_content)
  const showQuoted = (event: MouseEvent) => {
    event.stopPropagation()
    if (msg.reply_to_message_id) onShowMessage?.(msg.reply_to_message_id)
  }
  const preview = (
    <MessageQuoteFrame
      mine={msg.is_mine}
      onClick={onShowMessage ? showQuoted : undefined}
      head={quotedCard ? <ComposerCardHead type={quotedCard.type} agentUserId={quoterIsAgent ? msg.sender_user_id : null} />
        : quotedSenderName(msg, memberProfiles)}
      text={quotedText}
      preview={Boolean(disclosure)}
    />
  )
  return disclosure ? <ChatReplyQuote disclosure={disclosure} onJump={onShowMessage ? () => onShowMessage(msg.reply_to_message_id!) : undefined}>{preview}</ChatReplyQuote> : preview
}

/**
 * 私聊里引的那一条:气泡上方一行「发送者 · 短摘要」(owner 10-28,与会话页 #705 同一格式),点一下跳到被引用的消息。
 * 私聊里能引的只有这条私聊自己的消息,所以没有群名那一段;发送者写被引那条自己的发送者(本人、对方、agent 照写),
 * 引的是 Agent 卡 时照 gugu-dev#181 写卡头。明确回复目标保留无字标记；悬停标记时展示引用正文（只有桌面），按标记跳到被引那条。
 * 群里照旧是上面的 MessageQuote。
 */
export function DirectMessageQuote({ msg, quoterIsAgent, memberProfiles, onShowMessage, disclosure }: {
  msg: MessageItem
  disclosure?: ReplyQuoteDisclosure
  quoterIsAgent: boolean
  memberProfiles?: Record<string, MemberProfileCardModel>
  onShowMessage?: (id: string) => void
}) {
  const { t } = useTranslation('messaging')
  const noticeText = useQuotedSystemNoticeText(msg)
  const { card: quotedCard, text: quotedText } = quotedContentView(noticeText ?? partialQuotedContent(msg)?.quoteText ?? widgetMessagePreview(msg.reply_to_content) ?? msg.reply_to_content)
  const sender = quotedCard ? <ComposerCardHead type={quotedCard.type} agentUserId={quoterIsAgent ? msg.sender_user_id : null} />
    : quotedSenderName(msg, memberProfiles)
  const source = quotedText
  const summary = quoteSummary(source)
  const showQuoted = (event: MouseEvent) => {
    event.stopPropagation()
    if (msg.reply_to_message_id) onShowMessage?.(msg.reply_to_message_id)
  }
  const preview = (
    <div data-testid="direct-message-quote" role={onShowMessage ? 'button' : undefined} title={t('message.showQuoted')} onClick={onShowMessage ? showQuoted : undefined}
      className={`flex max-w-full min-w-0 items-center gap-[5px] overflow-hidden whitespace-nowrap px-[2px] text-[length:var(--font-caption)] leading-[var(--lh-caption)] text-[var(--muted-fg)] ${onShowMessage ? 'cursor-pointer' : ''}`}>
      {!disclosure && <Reply className="size-3 shrink-0" aria-hidden />}
      {sender && <span className="max-w-[60%] shrink-0 truncate font-semibold">{sender} ·</span>}
      <span className="min-w-0 truncate">{summary}</span>
    </div>
  )
  return disclosure ? <ChatReplyQuote disclosure={disclosure} onJump={onShowMessage ? () => onShowMessage(msg.reply_to_message_id!) : undefined}>
    <MessageQuoteFrame mine={msg.is_mine} head={sender} text={source} onClick={onShowMessage ? showQuoted : undefined} preview />
  </ChatReplyQuote> : preview
}
