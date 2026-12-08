import { CallBadge } from './CallBadge'
import { useTranslation } from 'react-i18next'
import { MessageSquare } from '@/lib/icons'
import { chatAttention, chatHasUnread } from '@gugu/core/shared/ui/chatModels'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { Chip } from '../ui/Chip'
import { MenuItem, MenuSearch, useMenuSearch } from '../ui/Menu'
import { openTopicChat } from '@/hooks/useTopicSurface'
import { useGroupTopics } from './useGroupTopics'
import { ConversationRowContextMenu } from './ConversationRowContextMenu'
import { useRowContextMenu } from '../../hooks/useRowContextMenu'
import { useMarkChatsRead } from '../../hooks/useMarkChatsRead'
import { hasUnreadInRows } from '@renderer/lib/conversation-row-menu'
import { RowHoverCardController } from '../ui/rowHoverCardController'
import { useChatPreviewHover } from '../chatPreviewHover'

/**
 * The topic menu's hover card: the topic's last messages beside its row, while Ctrl/Cmd is held (a plain hover
 * over the topic list should not pull at the reader, owner 11-30). */
const topicMenuPreviewCard = new RowHoverCardController('topic-menu', undefined, { modifier: true })

/** A topic's mark wherever it is drawn: the calls on you as a red @count, else a grey dot for news that does not call you. */
export function TopicAttention({ calls, unread, latest }: { calls: number; unread: boolean; latest?: ChatItem['latest_call'] }) {
  const { t } = useTranslation('messaging')
  if (calls > 0) return <CallBadge count={calls} latest={latest} at />
  return unread ? <Chip shape="dot" role="img" aria-label={t('chatList.newsNotCallingYou')} title={t('chatList.newsNotCallingYou')} /> : null
}

export function GroupTopicsRows({ chatId }: { chatId: string }) {
  const { t } = useTranslation('messaging')
  const topics = useGroupTopics(chatId)
  const { search, shown } = useMenuSearch(topics, topic => topic.name)
  return <>
    {search && <MenuSearch {...search} />}
    {shown.map(topic => <TopicMenuRow key={topic.id} topic={topic} topics={topics} />)}
    {topics.length === 0 && <MenuItem disabled><span className="flex flex-col gap-1">{t('history.empty.topics')}<small className="text-[length:var(--font-caption)] text-[var(--muted-fg)]">{t('topic.menu.emptyHint')}</small></span></MenuItem>}
  </>
}

/** A row of the shared menu (MenuItem): the topic's icon and name, its mark at the trailing edge (TopicAttention). */
function TopicMenuRow({ topic, topics }: { topic: ChatItem; topics: ChatItem[] }) {
  const menu = useRowContextMenu()
  const markRead = useMarkChatsRead()
  const preview = useChatPreviewHover(topicMenuPreviewCard, topic)
  return <>
    {menu.menuPos && <ConversationRowContextMenu {...menu.menuPos} onClose={menu.closeMenu} entry="topic-popup"
      state={{ kind: 'topic', hasUnread: hasUnreadInRows([topic]), hasTopicsUnread: hasUnreadInRows(topics) }}
      run={{ 'mark-read': () => markRead(topic.id), 'mark-topics-read': () => markRead(topics.map((row) => row.id)) }} />}
    <MenuItem data-testid="group-menu-topic" icon={<MessageSquare />} onClick={() => openTopicChat(topic.id)}
      render={<div data-pane-opener="" {...preview.hover} onContextMenu={(event) => { preview.dismiss(); menu.onContextMenu(event) }} />}
      mark={<TopicAttention calls={chatAttention(topic).askingYou} unread={chatHasUnread(topic)} latest={topic.latest_call} />}>{topic.name}</MenuItem>
    {preview.card}
  </>
}
