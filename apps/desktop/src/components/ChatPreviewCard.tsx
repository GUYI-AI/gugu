import { useTranslation } from 'react-i18next'
import type { ChatItem, MessageItem } from '@gugu/core/shared/types/chat'
import { computeGroupedWithPrev } from '@gugu/core/shared/ui/messageListModels'
import { formatCalendarDay } from '@/i18n/format'
import { useLocale } from '@/i18n/useLocale'
import { useChatStore } from '../store/chatContext'
import { shownMemberName } from '../lib/memberFallbackName'
import { useChatPreviewMessages } from '../hooks/useChatPreviewMessages'
import type { MemberProfileCardModel } from './MemberProfileCard'
import { MessageBubble } from './chat/MessageBubble'
import { MessageSenderProvider } from './chat/MessageSenderProvider'
import { MessageRow } from './chat/MessageRow'
import { MESSAGE_ROW_STYLE } from './chat/avatarTrack'
import { shouldShowTimeDivider } from './chat/messageRowTime'
import { Chip } from './ui/Chip'
import { RefreshFailed } from './ui/RefreshFailed'
import { RowHoverCard } from './ui/RowHoverCard'
import type { RowHoverCardController } from './ui/rowHoverCardController'

const inactive = () => undefined

/**
 * A chat's (a topic's, a linked chat's) hover card: its name and its last messages, drawn as the message stream draws
 * them (MessageList's row: its row element, the bubble, grouping and time dividers), inert like the assistant's streaming reply.
 * The surface and its timing are the row hover card's.
 */
export function ChatPreviewCard({ card, rowKey, anchor, chat, side }: {
  card: RowHoverCardController
  rowKey: string
  anchor: () => Element | null
  chat: ChatItem
  side?: 'top' | 'right' | 'bottom' | 'left'
}) {
  const { t } = useTranslation('messaging')
  const { resolvedLocale } = useLocale()
  const { identitiesById } = useChatStore('identitiesById')
  const reading = useChatPreviewMessages(chat)
  const group = chat.kind === 'group' || chat.kind === 'topic'
  const profileOf = (message: MessageItem): MemberProfileCardModel | null => {
    const identity = message.sender_user_id ? identitiesById[message.sender_user_id] : undefined
    return identity ? { id: identity.id, displayName: shownMemberName(identity.display_name, identity.removed_at), avatar: identity.avatar, email: null, type: identity.type, role: 'member' } : null
  }
  const rows = (messages: MessageItem[]) => messages.map((message, index) => {
    const divider = shouldShowTimeDivider(messages, index)
    const next = messages[index + 1]
    const profile = profileOf(message)
    return <MessageRow key={message.id} messageId={message.id} style={MESSAGE_ROW_STYLE}>
      {divider && <div className="mt-[var(--spacing-sm)] mb-[var(--spacing-xs)] select-none text-center"><Chip>{formatCalendarDay(message.created_at, { withTime: true }, resolvedLocale)}</Chip></div>}
      <MessageSenderProvider message={message} group={group}>
        <MessageBubble msg={message} isGroup={group} isAgent={profile?.type === 'agent'} memberProfile={profile} showReadReceipt={false}
          groupedWithPrev={computeGroupedWithPrev({ showTimeDivider: divider, prevMsg: messages[index - 1] ?? null, msg: message, prevIsThreadRoot: false })}
          groupedWithNext={!!next && computeGroupedWithPrev({ showTimeDivider: shouldShowTimeDivider(messages, index + 1), prevMsg: message, msg: next, prevIsThreadRoot: false })}
          onReaction={inactive} onQuote={inactive} onForward={inactive} onDelete={inactive} />
      </MessageSenderProvider>
    </MessageRow>
  })
  return (
    <RowHoverCard card={card} rowKey={rowKey} anchor={anchor} side={side} label={t('chatPreview.dialog', { name: chat.name })}
      className="flex max-h-[min(60dvh,var(--available-height))] w-[400px] max-w-[calc(100vw-32px)] flex-col">
      <div className="shrink-0 truncate px-4 py-3 text-[length:var(--font-body)] font-medium">{chat.name}</div>
      {/* flex-col-reverse: the list opens scrolled to its end, the newest message in view (a scroll set at mount runs before
          the popup's height is bounded); so what is drawn last comes first. Inert: a preview is looked at, not used. */}
      <div data-slot="chat-preview" data-preview-status={reading.state}
        className="flex min-h-0 flex-col-reverse overflow-y-auto overscroll-contain border-t border-[var(--border-color)] py-2">
        <RefreshFailed reading={reading} />
        <div inert>
          {reading.state === 'value' && rows(reading.value)}
          {reading.state === 'unknown' && <p className="px-4 text-[length:var(--font-caption)] text-[var(--text-secondary)]">{t('chatPreview.loading')}</p>}
          {reading.state === 'value' && reading.value.length === 0 && <p className="px-4 text-[length:var(--font-caption)] text-[var(--text-secondary)]">{t('chatPreview.empty')}</p>}
        </div>
      </div>
    </RowHoverCard>
  )
}
