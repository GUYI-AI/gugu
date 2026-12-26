import { Fragment, type ComponentType, type ReactNode } from 'react'
import { UnreadMark } from '../AvatarUnread'
import { useTranslation } from 'react-i18next'
import { TopicMark } from './TopicMark'
import { MessageSquare } from '@/lib/icons'
import { chatAttention } from '@gugu/core/shared/ui/chatModels'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { MenuItem, MenuSearch, useMenuSearch } from '../ui/Menu'
import { PinnedMark } from '../ui/PinnedMark'
import { openTopicChat } from '@/hooks/useTopicSurface'
import { ConversationRowContextMenu } from './ConversationRowContextMenu'
import { useRowContextMenu } from '../../hooks/useRowContextMenu'
import { markChatUnread } from '@/lib/messages/unreadReminder'
import { useMarkChatsRead } from '../../hooks/useMarkChatsRead'
import { useLongPress } from '../../hooks/useLongPress'
import { useMobileShell } from '../../hooks/useMobileShell'
import { useChatStore } from '../../store/chatContext'
import { useToast } from '../toastContext'
import { messageForUser } from '@/lib/userFacingError'
import { hasUnreadInRows } from '@renderer/lib/conversation-row-menu'
import { RowHoverCardController } from '../ui/rowHoverCardController'
import { useChatPreviewHover } from '../chatPreviewHover'

/**
 * The topic menu's hover card: the topic's last messages beside its row, while Ctrl/Cmd is held (a plain hover
 * over the topic list should not pull at the reader, owner 11-30). */
const topicMenuPreviewCard = new RowHoverCardController('topic-menu', undefined, { modifier: true })

/** Only a real call in a topic carries the @ prefix. */
export function TopicAttention({ calls, unread, span, marked, latest }: { calls: number; unread: boolean; span?: ChatItem['unread_span']; marked?: boolean; latest?: ChatItem['latest_call'] }) {
  return <UnreadMark calls={calls} news={unread} span={span} marked={marked} latest={latest} at />
}

/** A topic in the menu: its chat-list row when the reader has one (`chat`), else only what the group lists of it. */
export type TopicMenuRowModel = { id: string; name: string; chat: ChatItem | null }

/**
 * The topics of a group, as rows of the shared menu: the desktop 详情 page's Topics tile and the phone's Topics button
 * draw these same rows. The caller gives the rows (the desktop its chat-list topics, the phone every topic the group
 * lists) and their order.
 */
export function GroupTopicsRows({ topics, currentId, lead, onOpen = openTopicChat, list: List = Fragment, empty }: {
  topics: readonly TopicMenuRowModel[]
  /** The topic the reader is in: its row carries the menu's trailing check. */
  currentId?: string
  /** Rows above the topics (the phone's way back to the group); they go while a search is typed. */
  lead?: ReactNode
  onOpen?: (topicId: string) => void
  /** Holds the rows apart from the search over them (the phone's drawer scrolls only the rows). */
  list?: ComponentType<{ children: ReactNode }>
  /** What stands in for the rows when there are no topics; the menu's own disabled row without it. */
  empty?: ReactNode
}) {
  const { t } = useTranslation('messaging')
  const { search, shown } = useMenuSearch(topics, topic => topic.name)
  const mobile = useMobileShell()
  const chats = topics.flatMap(topic => topic.chat ? [topic.chat] : [])
  if (topics.length === 0 && !lead && empty) return <>{empty}</>
  return <>
    {search && <MenuSearch {...search} clearLabel={mobile ? t('chatList.clearSearch') : undefined} />}
    <List>
      {!search?.value && lead}
      {shown.map(topic => <TopicMenuRow key={topic.id} topic={topic} chats={chats} checked={currentId === undefined ? undefined : topic.id === currentId} onOpen={onOpen} />)}
      {topics.length === 0 && <MenuItem disabled><span className="flex flex-col gap-1">{t('history.empty.topics')}<small className="text-[length:var(--font-caption)] text-[var(--muted-fg)]">{t('topic.menu.emptyHint')}</small></span></MenuItem>}
    </List>
  </>
}

type TopicRowProps = { topic: TopicMenuRowModel; checked?: boolean; onOpen: (topicId: string) => void }

/** A row of the shared menu (MenuItem): the topic's icon and name, its mark at the trailing edge (TopicAttention). */
function TopicMenuRow({ topic, chats, ...row }: TopicRowProps & { chats: ChatItem[] }) {
  return topic.chat ? <OwnTopicMenuRow topic={topic} chat={topic.chat} chats={chats} {...row} /> : <TopicMenuItem topic={topic} {...row} />
}

function TopicMenuItem({ topic, checked, onOpen, row, mark }: TopicRowProps & { row?: React.HTMLAttributes<HTMLDivElement>; mark?: ReactNode }) {
  const mobile = useMobileShell()
  return <MenuItem data-testid="group-menu-topic" icon={mobile ? <MessageSquare /> : <TopicMark sourceId={topic.chat?.source_chat_id} size={20} />} checked={checked} onClick={() => onOpen(topic.id)}
    render={<div data-pane-opener="" data-topic-id={topic.id} {...row} />} mark={mark}>{topic.name}</MenuItem>
}

/** A topic the reader has a chat-list row for: its marks, its preview, and its own menu on right click or a long press
 * (mark read, pin). */
function OwnTopicMenuRow({ chat, chats, ...row }: TopicRowProps & { chat: ChatItem; chats: ChatItem[] }) {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  const { pinChat } = useChatStore('pinChat')
  const mobile = useMobileShell()
  const menu = useRowContextMenu()
  const markRead = useMarkChatsRead()
  const preview = useChatPreviewHover(topicMenuPreviewCard, chat)
  const longPress = useLongPress(at => { if (mobile) { preview.dismiss(); menu.openMenu(at) } })
  const pinned = Boolean(chat.is_pinned)
  const pin = () => { pinChat(chat.id, !pinned).catch((error: unknown) => toast(t('chatArea.management.pinFailed', { reason: messageForUser(error) }), 'error')) }
  return <>
    {menu.menuPos && <ConversationRowContextMenu {...menu.menuPos} onClose={menu.closeMenu} entry="topic-popup"
      state={{ kind: 'topic', hasUnread: hasUnreadInRows([chat]), hasTopicsUnread: hasUnreadInRows(chats), pinned }}
      run={{ 'mark-read': () => markRead(chat.id), 'mark-unread': () => markChatUnread(chat.id), 'mark-topics-read': () => markRead(chats.map((one) => one.id)), pin }} />}
    <TopicMenuItem {...row}
      row={{ ...(mobile ? longPress : preview.hover), onContextMenu: (event) => { preview.dismiss(); menu.onContextMenu(event) } }}
      mark={<><TopicAttention calls={mobile ? chatAttention(chat).askingYou : chatAttention(chat).callsYou} unread={hasUnreadInRows([chat])} span={mobile ? undefined : chat.unread_span} marked={chat.marked_unread} latest={chat.latest_call} />{mobile && pinned && <PinnedMark />}</>} />
    {preview.card}
  </>
}
