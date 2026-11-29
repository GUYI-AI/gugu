import { useTranslation } from 'react-i18next'
import type { ChatItem, MessageItem } from '@gugu/core/shared/types/chat'
import { useChatStore } from '../store/chatContext'
import { useChatPreviewMessages } from '../hooks/useChatPreviewMessages'
import { topicsBySourceMessage, topicsOfChat, topicsSourceChatId } from '../hooks/useTopics'
import { buildMemberProfileMap } from './memberProfileModels'
import { MessageBubble } from './chat/MessageBubble'
import { MessageSenderProvider } from './chat/MessageSenderProvider'
import { MessageRow } from './chat/MessageRow'
import { MessageRowContent } from './chat/MessageRowContent'
import { MESSAGE_ROW_STYLE } from './chat/avatarTrack'
import { messageRowPlacement, senderProfile } from './chat/messageRowView'
import { RefreshFailed } from './ui/RefreshFailed'
import { RowHoverCard } from './ui/RowHoverCard'
import type { RowHoverCardController } from './ui/rowHoverCardController'

const inactive = () => undefined

/**
 * A chat's (a topic's, a linked chat's) hover card: its last messages, drawn as the message stream draws them (its row
 * element, placement, sender profiles, row content and bubble), inert like the assistant's streaming reply. The row or
 * link it opens from already names the chat. The surface and its timing are the row hover card's.
 * What the card has without a request: profiles from identities alone (no roster read, no presence subscription, so an
 * agent's avatar carries no live status badge here); topic anchors when the line's topics are already read on this device;
 * no agent-flood notice (that notice reads its own adjustment), so that message is drawn as its plain system text.
 */
export function ChatPreviewCard({ card, rowKey, anchor, chat, side }: {
  card: RowHoverCardController
  rowKey: string
  anchor: () => Element | null
  chat: ChatItem
  side?: 'top' | 'right' | 'bottom' | 'left'
}) {
  const { t } = useTranslation('messaging')
  const { identitiesById } = useChatStore('identitiesById')
  const reading = useChatPreviewMessages(chat)
  const group = chat.kind === 'group' || chat.kind === 'topic'
  const rows = (messages: MessageItem[]) => {
    const profiles = buildMemberProfileMap(null, identitiesById, {}, messages)
    const source = topicsSourceChatId(chat)
    const topics = source ? topicsOfChat.peekValue(source) : undefined
    const anchors = topics && topicsBySourceMessage(topics)
    return messages.map((message, index) => {
      const placement = messageRowPlacement(messages, index, message, messages[index - 1] ?? null, messages[index + 1] ?? null)
      const profile = senderProfile(message, profiles)
      return <MessageRow key={message.id} messageId={message.id} style={MESSAGE_ROW_STYLE}>
        <MessageRowContent msg={message} showTimeDivider={placement.showTimeDivider} taskRecipient={undefined} floodNotice={false} selecting={false}
          mobile={false} memberProfiles={profiles} anchoredTopics={anchors?.get(message.id)} onOpenFile={undefined} onAgentFloodUndone={undefined}
          onMentionMember={undefined} onOpenTopicAnchor={inactive}>
          <MessageSenderProvider message={message} group={group}>
            <MessageBubble msg={message} isGroup={group} isAgent={profile?.type === 'agent'} memberProfile={profile} memberProfiles={profiles}
              showReadReceipt={false} groupedWithPrev={placement.groupedWithPrev} groupedWithNext={placement.groupedWithNext}
              onReaction={inactive} onQuote={inactive} onForward={inactive} onDelete={inactive} />
          </MessageSenderProvider>
        </MessageRowContent>
      </MessageRow>
    })
  }
  return (
    <RowHoverCard card={card} rowKey={rowKey} anchor={anchor} side={side} label={t('chatPreview.dialog', { name: chat.name })}
      className="flex max-h-[min(60dvh,var(--available-height))] w-[400px] max-w-[calc(100vw-32px)] flex-col">
      {/* flex-col-reverse: the list opens scrolled to its end, the newest message in view (a scroll set at mount runs before
          the popup's height is bounded); so what is drawn last comes first. Inert: a preview is looked at, not used. */}
      <div data-slot="chat-preview" data-preview-status={reading.state}
        className="flex min-h-0 flex-col-reverse overflow-y-auto overscroll-contain py-2">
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
