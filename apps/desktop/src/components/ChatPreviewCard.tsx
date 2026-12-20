import { useSupportDm } from '@/features/support/supportContext'
import { AwaitingNetwork } from '@/components/connection/LinkDown'
import { messageForUser } from '@/lib/userFacingError'
import { useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentDisplayStatus, ChatItem } from '@gugu/core/shared/types/chat'
import { isRoomChat } from '@gugu/core/shared/ui/chatModels'
import type { FlowListHandle } from '@/lib/flowList'
import { useAuth } from '../store/auth'
import { useChatStore } from '../store/chatContext'
import { ChatLineScope } from '../store/chatLineScope'
import { useMessageMemberProfiles } from '../hooks/useMessageMemberProfiles'
import { topicsBySourceMessage, topicsOfChat, topicsSourceChatId } from '../hooks/useTopics'
import { useChatRows } from './chat/chatRows'
import { MessageList } from './chat/MessageList'
import { MessageLoadFailure } from './chat/MessageLoadFailure'
import { readOnlyRowProps } from './chat/readOnlyRowProps'
import { useMessageListViewport } from './chat/useMessageListViewport'
import { useToast } from './toastContext'
import { RowHoverCard } from './ui/RowHoverCard'
import type { ChatPreviewCardProps } from './preview-view-ports'

const NO_STATUSES: Record<string, AgentDisplayStatus> = {}
const none = () => undefined

/**
 * A chat's (a topic's, a linked chat's) hover card: the chat's own message list, as the chat area mounts it, only looked at.
 * The line is observed passively: it shows what this device holds and reads like an opening only when it holds nothing.
 * The row or link it opens from already names the chat. The surface and its timing are the row hover card's.
 */
export function ChatPreviewCard({ card, rowKey, anchor, chat, side }: ChatPreviewCardProps) {
  const { t } = useTranslation('messaging')
  return (
    <RowHoverCard card={card} rowKey={rowKey} anchor={anchor} side={side} label={t('chatPreview.dialog', { name: chat.name })}
      className="flex max-h-[min(60dvh,var(--available-height))] w-[400px] max-w-[calc(100vw-32px)] flex-col">
      <ChatLineScope chatId={chat.id} passive><ChatPreviewList chat={chat} /></ChatLineScope>
    </RowHoverCard>
  )
}

/**
 * What the card has without a request: profiles from identities alone (no roster read, no presence subscription, so an
 * agent's avatar carries no live status badge here); topic anchors when the line's topics are already read on this device;
 * no agent-flood notice; no read rings.
 */
function ChatPreviewList({ chat }: { chat: ChatItem }) {
  const { t } = useTranslation('messaging')
  const { user } = useAuth()
  const { toast } = useToast()
  const line = useChatStore('identitiesById', 'messages', 'messageWindow', 'loadingMessages', 'messagesError', 'refreshMessages', 'unreadEntry',
    'setFollowingTail', 'loadMessageAnchor', 'loadOlderMessages', 'loadNewerMessages', 'returnToLatestMessages')
  const support = useSupportDm(chat)
  const { rows, listedMessages } = useChatRows(line.messages, undefined, user?.id, support?.customer)
  const listRef = useRef<FlowListHandle | null>(null)
  const isAtBottomRef = useRef(true)
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const resetKey = `${chat.id}#${line.messageWindow?.viewVersion ?? 0}`
  const viewport = useMessageListViewport({ line, chatId: chat.id, messageIds: rows.map((row) => row.message.id), listedMessages, resetKey,
    activationKey: chat.id, viewportKey: 'chat-preview', remember: false, presented: true, navigate: false, navigationTarget: false, listRef, isAtBottomRef,
    setFlashMessageId: none, flashTimerRef, onError: (error) => toast(messageForUser(error, { fallback: t('chatArea.loadFailedTitle'), scope: 'chat/preview-history' }), 'error') })
  const memberProfiles = useMessageMemberProfiles({ chat, userId: user?.id, roster: null, agentStatuses: NO_STATUSES, identitiesById: line.identitiesById, messages: line.messages })
  const source = topicsSourceChatId(chat)
  const topics = source ? topicsOfChat.peekValue(source) : undefined
  const topicAnchors = useMemo(() => topics && topicsBySourceMessage(topics), [topics])
  const rowProps = useMemo(() => readOnlyRowProps({ rows, messages: listedMessages, isRoomChat: isRoomChat(chat.kind), memberProfiles, topicAnchors }),
    [chat.kind, listedMessages, memberProfiles, rows, topicAnchors])
  if (line.messagesError && rows.length === 0) return <MessageLoadFailure error={line.messagesError} inline={false} onRetry={() => line.refreshMessages(chat.id)} />
  if (viewport.readBackError && rows.length === 0) return <MessageLoadFailure error={viewport.readBackError} inline={false} onRetry={viewport.retryReadBack} />
  if (rows.length === 0) return <p className="px-4 py-3 text-[length:var(--font-caption)] text-[var(--text-secondary)]">{line.loadingMessages || viewport.readingBack ? <AwaitingNetwork>{t('chatPreview.loading')}</AwaitingNetwork> : t('chatPreview.empty')}</p>
  return <MessageList readOnly rows={rows} rowProps={rowProps} resetKey={resetKey} listRef={listRef} scrollerRef={viewport.setScrollerRef}
    initialTopMostItemIndex={viewport.openLocation()} followTail={viewport.followTail} onAtBottomChange={viewport.onAtBottomChange} />
}
