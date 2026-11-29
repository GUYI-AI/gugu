import { useTranslation } from 'react-i18next'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { useChatStore } from '../store/chatContext'
import { shownMemberName } from '../lib/memberFallbackName'
import { useChatPreviewMessages } from '../hooks/useChatPreviewMessages'
import { ReadOnlyMessageBubble } from './chat/ReadOnlyMessageBubble'
import { MessageBody } from './chat/MessageBody'
import { RefreshFailed } from './ui/RefreshFailed'
import { RowHoverCard } from './ui/RowHoverCard'
import type { RowHoverCardController } from './ui/rowHoverCardController'
import { MESSAGE_PREVIEW_STYLE } from './MessagePreviewCard'

/**
 * A chat's (a topic's, a linked chat's) hover card: its name and its last messages, drawn by the chat's own read-only
 * message frame and body. The surface and its timing are the row hover card's; the layout is MessagePreviewCard's.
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
  return (
    <RowHoverCard card={card} rowKey={rowKey} anchor={anchor} side={side} label={t('chatPreview.dialog', { name: chat.name })}>
      <div className="mp-card" data-slot="chat-preview" data-preview-status={reading.state}>
        <style>{MESSAGE_PREVIEW_STYLE}</style>
        <div className="mp-hd"><span className="mp-name">{chat.name}</span></div>
        {/* column-reverse: the list opens scrolled to its end, the newest message in view (a scroll set at mount would run
            before the popup's height is bounded). So its children are newest first; on screen, oldest is on top. */}
        <div className="mp-turns" style={{ flexDirection: 'column-reverse' }}>
          <RefreshFailed reading={reading} />
          {reading.state === 'unknown' && <div className="mp-note">{t('chatPreview.loading')}</div>}
          {reading.state === 'value' && reading.value.length === 0 && <div className="mp-note">{t('chatPreview.empty')}</div>}
          {reading.state === 'value' && [...reading.value].reverse().map((message) => {
            const identity = message.sender_user_id ? identitiesById[message.sender_user_id] : undefined
            const sender = { display_name: identity ? shownMemberName(identity.display_name, identity.removed_at) : '', avatar: identity?.avatar, type: identity?.type }
            return <ReadOnlyMessageBubble key={message.id} message={message} mobile={false} sender={sender}>
              {message.retracted_at
                ? <span className="italic text-muted-foreground">{t('message.retracted')}</span>
                : <MessageBody message={message} compact={false} isGroup={chat.kind === 'group' || chat.kind === 'topic'} senderName={sender.display_name} time={null} readOnly />}
            </ReadOnlyMessageBubble>
          })}
        </div>
      </div>
    </RowHoverCard>
  )
}
