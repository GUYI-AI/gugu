import { useContext, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { badgeOf } from '@gugu/core/shared/chat-list/attention'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { PhoneChatChevronLeft, X } from '@/lib/icons'
import { PhoneConversationHeading } from '@/mobile/chat/PhoneConversationHeading'
import { PhoneTopicHeadDragContext } from '@/mobile/chat/phoneTopicHeadDrag'
import { useChatStore, useChatStoreSelect } from '@/store/chatContext'
import { Chip } from '../ui/Chip'
import { IconButton } from '../ui/IconButton'
import { PaneHeader } from '../ui/Pane'
import '@/mobile/chat/room-composer-catalog'
import '@/mobile/chat/phone-topic-drawer.css'

/** The way back to the list, with what waits in the other conversations beside it, counted as the app icon counts it. */
function PhoneBackButton({ chat, onBack }: { chat: ChatItem; onBack: () => void }) {
  const { t } = useTranslation('messaging')
  // This conversation and its topics are already on screen.
  const line = chat.kind === 'topic' ? chat.source_chat_id : chat.id
  const elsewhere = useChatStoreSelect(({ chats }) =>
    badgeOf(chats.filter((other) => (other.kind === 'topic' ? other.source_chat_id : other.id) !== line)))
  return (
    <IconButton size="lg" aria-label={elsewhere > 0 ? t('chatArea.backToListUnread', { count: elsewhere }) : t('chatArea.backToList')} title={t('common.back')} onClick={onBack}>
      <PhoneChatChevronLeft />
      {elsewhere > 0 ? <Chip shape="count" className="gg-phone-back-count">{elsewhere > 99 ? '99+' : elsewhere}</Chip> : null}
    </IconButton>
  )
}

/**
 * The head of a conversation that is a page of its own (a phone's, a window's); in a block, ChatBlockHead puts the same
 * title and actions into the block's head. A topic on a phone is a drawer over the conversation it came from
 * (PhoneChatLayers): its head is the drawer's, with ✕ where a page has its way back.
 */
export function ChatPageHeader({ chat, name, avatar, isAgent, source, sourceName, mobile, onBack, onOpenInfo, actions }: {
  chat: ChatItem
  name: string
  avatar: string | null
  isAgent: boolean
  /** The conversation a topic came from, while the reader can see it. */
  source: ChatItem | undefined
  sourceName: string | null
  mobile: boolean
  /** Back to the list; from a topic's drawer, back to its source. */
  onBack?: () => void
  onOpenInfo: () => void
  actions: ReactNode
}) {
  const { t } = useTranslation(['messaging', 'mobileRoomControls'])
  const { identitiesById } = useChatStore('identitiesById')
  const drag = useContext(PhoneTopicHeadDragContext)
  const sourcePeer = source?.peer_user_id ? identitiesById[source.peer_user_id] : undefined
  const heading = <PhoneConversationHeading
    name={name}
    identity={mobile ? { chat, source, sourceName,
      avatar: source?.peer_user_id ? sourcePeer?.avatar ?? null : source?.avatar ?? avatar,
      isAgent: source ? sourcePeer?.type === 'agent' : isAgent } : undefined}
    label={t('chatArea.conversationProfile')}
    onOpen={onOpenInfo}
  />
  const marks = { 'data-chat-area-header': '', 'data-chat-context-id': chat.id }
  if (mobile && chat.kind === 'topic') return <header {...marks} {...drag} data-phone-topic-header="" className="gg-phone-topic-head">
    {heading}
    <div className="gg-phone-topic-actions">
      {actions}
      {onBack && <IconButton data-phone-topic-close="" aria-label={t('mobileRoomControls:closeTopic')} title={t('mobileRoomControls:closeTopic')} onClick={onBack}><X /></IconButton>}
    </div>
  </header>
  return <PaneHeader
    {...marks} divider data-phone-header-row={mobile ? '' : undefined} mobile={mobile} centered={mobile}
    style={{
      background: mobile ? 'transparent' : 'var(--bg)',
      // agent 单聊:小鸟比头栏高几像素,允许它探出头栏(见 tokens.css .gg-agent-header)。
      overflow: 'hidden',
    }}
    leading={mobile && onBack ? <PhoneBackButton chat={chat} onBack={onBack} /> : null}
    title={heading}
    subtitle={!mobile && sourceName ? <span data-phone-header-source="">{sourceName}</span> : undefined}
    actions={actions}
  />
}
