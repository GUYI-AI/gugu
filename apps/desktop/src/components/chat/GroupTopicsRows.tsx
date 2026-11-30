import { useTranslation } from 'react-i18next'
import { chatAttention, chatHasUnread } from '@gugu/core/shared/ui/chatModels'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { Chip } from '../ui/Chip'
import { MenuItem } from '../ui/Menu'
import { ListRowContent } from '../ui/ListRow'
import { openTopicChat } from '@/hooks/useTopicSurface'
import { useGroupTopics } from './useGroupTopics'
import { ConversationRowContextMenu } from './ConversationRowContextMenu'
import { useRowContextMenu } from '../../hooks/useRowContextMenu'
import { useMarkChatsRead } from '../../hooks/useMarkChatsRead'
import { hasUnreadInRows } from '../../session/shared/conversation-row-menu'
import { RowHoverCardController } from '../ui/rowHoverCardController'
import { useChatPreviewHover } from '../chatPreviewHover'
import './group-topics.css'

/**
 * The topic menu's hover card: the topic's last messages beside its row, while Ctrl/Cmd is held (a plain hover
 * over the topic list should not pull at the reader, owner 11-30). */
const topicMenuPreviewCard = new RowHoverCardController('topic-menu', undefined, { modifier: true })

/** 行几何是 ListRow 的(会话列表同一把尺),这里只把菜单行的上下内距换成列表行的。 */
const topicRowStyle = { padding: 'var(--row-pad) 10px' }


/** 叫到你的条数:红底,和项目行上的数同一个来源。 */
function TopicCallChip({ count, at = false }: { count: number; at?: boolean }) {
  return <Chip tone="danger" shape="count">{at ? '@' : ''}{count > 99 ? '99+' : count}</Chip>
}

/** A topic's mark wherever it is drawn: the calls on you as a red @count, else a grey dot for news that does not call you. */
export function TopicAttention({ calls, unread }: { calls: number; unread: boolean }) {
  const { t } = useTranslation('messaging')
  if (calls > 0) return <TopicCallChip count={calls} at />
  return unread ? <Chip shape="dot" role="img" aria-label={t('chatList.newsNotCallingYou')} title={t('chatList.newsNotCallingYou')} /> : null
}

export function GroupTopicsRows({ chatId }: { chatId: string }) {
  const { t } = useTranslation('messaging')
  const topics = useGroupTopics(chatId)
  return <div className="gg-topic-list">
    {topics.map(topic => <TopicMenuRow key={topic.id} topic={topic} topics={topics} />)}
    {topics.length === 0 && <MenuItem disabled><span className="gg-topic-empty">{t('history.empty.topics')}<small>{t('topic.menu.emptyHint')}</small></span></MenuItem>}
  </div>
}

function TopicMenuRow({ topic, topics }: { topic: ChatItem; topics: ChatItem[] }) {
  const menu = useRowContextMenu()
  const markRead = useMarkChatsRead()
  const calls = chatAttention(topic).askingYou
  const preview = useChatPreviewHover(topicMenuPreviewCard, topic)
  return <><div className="gg-topic-menu-row" data-topic-id={topic.id} {...preview.hover} onContextMenu={(event) => { preview.dismiss(); menu.onContextMenu(event) }}>
    {menu.menuPos && <ConversationRowContextMenu {...menu.menuPos} onClose={menu.closeMenu} entry="topic-popup"
      state={{ kind: 'topic', hasUnread: hasUnreadInRows([topic]), hasTopicsUnread: hasUnreadInRows(topics) }}
      run={{ 'mark-read': () => markRead(topic.id), 'mark-topics-read': () => markRead(topics.map((row) => row.id)) }} />}
    <MenuItem data-testid="group-menu-topic" data-pane-opener="" className="gg-topic-menu-open" style={topicRowStyle} render={<div data-emphasis={chatHasUnread(topic) || undefined} />} onClick={() => openTopicChat(topic.id)}>
      <ListRowContent title={topic.name}
        meta={<TopicAttention calls={calls} unread={chatHasUnread(topic)} />} />
    </MenuItem>
  </div>{preview.card}</>
}
