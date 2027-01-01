import { useContext, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { PhoneConversationHeading } from '@/mobile/chat/PhoneConversationHeading'
import { PhoneTopicHeadDragContext } from '@/mobile/chat/phoneTopicHeadDrag'
import { useChatStore } from '@/store/chatContext'
import { PaneHeader } from '../ui/Pane'
import { PhoneBackButton } from './PhoneBackButton'
import '@/mobile/chat/room-composer-catalog'
import '@/mobile/chat/phone-topic-drawer.css'

/**
 * The head of a conversation that is a page of its own (a phone's, a window's); in a block, ChatBlockHead puts the same
 * title and actions into the block's head. A topic on a phone is a drawer over the conversation it came from
 * (PhoneChatLayers): its head is the drawer's, with its own drag handle.
 */
export function ChatPageHeader({ chat, name, avatar, isAgent, source, sourceName, mobile, onBack, onOpenInfo, roomTools, actions }: {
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
  roomTools?: ReactNode
  actions: ReactNode
}) {
  const { t } = useTranslation('messaging')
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
    <div className="gg-phone-topic-tools">{roomTools}</div>
    {heading}
    <div className="gg-phone-topic-actions">{actions}</div>
  </header>
  const back = mobile && onBack ? <PhoneBackButton conversationId={chat.id} label={t('chatArea.backToList')} onBack={onBack} /> : null
  return <PaneHeader
    {...marks} divider data-phone-header-row={mobile ? '' : undefined} mobile={mobile} centered={mobile}
    style={{
      background: mobile ? 'transparent' : 'var(--bg)',
      // agent 单聊:小鸟比头栏高几像素,允许它探出头栏(见 tokens.css .gg-agent-header)。
      overflow: 'hidden',
    }}
    leading={roomTools ? <div className="flex items-center" data-phone-room-tools="">{back}{roomTools}</div> : back}
    title={heading}
    subtitle={!mobile && sourceName ? <span data-phone-header-source="">{sourceName}</span> : undefined}
    actions={actions}
  />
}
