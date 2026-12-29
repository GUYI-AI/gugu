import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, Folder, Hash, LayoutGrid, Search } from '@/lib/icons'
import { openLinkTarget } from '@/lib/guguLinks'
import { rendererLogger } from '@/lib/log'
import { searchInChat } from '@renderer/features/global-search/search-session'
import { folderItem } from '../../session/renderer/features/chats/chat-tabs/chat-panel-item'
import { openPanelItem } from '../../session/renderer/features/chats/chat-tabs/chat-layouts'
import { openApp } from '../appSlot/useOpenApp'
import { DetailsTile, DetailsTiles } from '../details/DetailsParts'
import { DropdownMenu, searchableMenuClassName } from '../ui/Menu'
import { Popover } from '../ui/Popover'
import { ChatAppsPicker } from './ChatAppsPicker'
import { useChatFolderName } from './chatFolderName'
import type { ChatKind } from '@gugu/core/shared/types/chat'
import { chatAttention, isRoomChat } from '@gugu/core/shared/ui/chatModels'
import { topicBackKey } from './topicAnchorModels'
import { GroupTopicsRows, TopicAttention } from './GroupTopicsRows'
import { topicMenuRows, useGroupTopics } from './useGroupTopics'

/**
 * The 详情 page's four tiles (第 16 版设计稿 .qa): what used to sit at the far end of the chat's strip — search, its
 * folder, its Apps, a group's topics (a topic's: back to its source). On the desktop 详情 page they are the only entry for each (the group's Files row is
 * the phone's).
 */
export function ChatDetailsQuickActions({ chatId, kind, sourceChatId, sourceKind, hideApps }: {
  hideApps?: boolean
  chatId: string
  kind: ChatKind
  sourceChatId?: string
  sourceKind?: ChatKind
}) {
  const { t } = useTranslation('messaging')
  const folderName = useChatFolderName()
  const appsAnchor = useRef<HTMLButtonElement>(null)
  const [appsOpen, setAppsOpen] = useState(false)
  const isGroup = kind === 'group'
  const topics = useGroupTopics(isGroup ? chatId : null)
  const topicCalls = topics.reduce((sum, topic) => sum + chatAttention(topic).callsYou, 0)
  return (
    <DetailsTiles>
      <DetailsTile icon={<Search />} label={t('groupDetails.search')} aria-label={t(isRoomChat(kind) ? 'groupDetails.searchHistory' : 'groupDetails.searchChat')} testId="chat-details-search" onClick={() => searchInChat(chatId)} />
      <DetailsTile icon={<Folder />} label={folderName} testId="chat-details-folder" onClick={() => openPanelItem(chatId, folderItem())} />
      {!hideApps && <Popover.Root open={appsOpen} modal={false} onOpenChange={setAppsOpen}>
        <Popover.Trigger ref={appsAnchor} render={<DetailsTile icon={<LayoutGrid />} label={t('header.apps')} testId="chat-details-apps" />} />
        {appsOpen ? <ChatAppsPicker chatId={chatId} anchor={appsAnchor} onOpen={(app) => openApp(app.extensionId, chatId)} onClose={() => setAppsOpen(false)} /> : null}
      </Popover.Root>}
      {isGroup ? <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger render={<DetailsTile icon={<Hash />} label={t('history.tabs.topics')} testId="chat-details-topics" mark={<TopicAttention calls={topicCalls} unread={false} />} />} />
        <DropdownMenu.Content className={searchableMenuClassName} align="end">
          <GroupTopicsRows topics={topicMenuRows(topics)} />
        </DropdownMenu.Content>
      </DropdownMenu.Root> : null}
      {sourceChatId ? <DetailsTile icon={<ArrowLeft />} label={t(topicBackKey(sourceKind))} testId="chat-details-back-to-group"
        onClick={() => { openLinkTarget({ kind: 'chat', chatId: sourceChatId }).catch((error: unknown) => rendererLogger('chat/details').error({ error, chatId: sourceChatId }, 'open the topic\'s source failed')) }} /> : null}
    </DetailsTiles>
  )
}
