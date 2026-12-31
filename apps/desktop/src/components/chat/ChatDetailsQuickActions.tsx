import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Folder, LayoutGrid, Search } from '@/lib/icons'
import { searchInChat } from '@renderer/features/global-search/search-session'
import { folderItem } from '../../session/renderer/features/chats/chat-tabs/chat-panel-item'
import { openPanelItem } from '../../session/renderer/features/chats/chat-tabs/chat-layouts'
import { openApp } from '../appSlot/useOpenApp'
import { DetailsTile, DetailsTiles } from '../details/DetailsParts'
import { Popover } from '../ui/Popover'
import { ChatAppsPicker } from './ChatAppsPicker'
import { useChatFolderName } from './chatFolderName'

/** Shortcuts for direct chats. Group, topic and personal agent details go straight to settings. */
export function ChatDetailsQuickActions({ chatId, hideApps }: {
  hideApps?: boolean
  chatId: string
}) {
  const { t } = useTranslation('messaging')
  const folderName = useChatFolderName()
  const appsAnchor = useRef<HTMLButtonElement>(null)
  const [appsOpen, setAppsOpen] = useState(false)
  return (
    <DetailsTiles>
      <DetailsTile icon={<Search />} label={t('groupDetails.search')} aria-label={t('groupDetails.searchChat')} testId="chat-details-search" onClick={() => searchInChat(chatId)} />
      <DetailsTile icon={<Folder />} label={folderName} testId="chat-details-folder" onClick={() => openPanelItem(chatId, folderItem())} />
      {!hideApps && <Popover.Root open={appsOpen} modal={false} onOpenChange={setAppsOpen}>
        <Popover.Trigger ref={appsAnchor} render={<DetailsTile icon={<LayoutGrid />} label={t('header.apps')} testId="chat-details-apps" />} />
        {appsOpen ? <ChatAppsPicker chatId={chatId} anchor={appsAnchor} onOpen={(app) => openApp(app.extensionId, chatId)} onClose={() => setAppsOpen(false)} /> : null}
      </Popover.Root>}
    </DetailsTiles>
  )
}
