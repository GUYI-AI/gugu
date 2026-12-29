import type { CSSProperties, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { GroupCollabSnapshot } from '@gugu/core/shared/types/chat'
import { useChatStoreSelect } from '../../store/chatContext'
import { useContactAliases } from '../../hooks/useContactAliases'
import { GroupFoldersPage } from './GroupFoldersPage'
import { GroupBotConnect, GroupBotList, GroupBotSettings } from './GroupBotPages'
import { useGroupBots } from './useGroupBots'
import type { useGroupFolderDetails } from './useGroupFolderDetails'
import { botPage, type BotPage } from './useSettingsPages'

/**
 * 群详情里不归群管理的那几页:设备与文件夹,和 gugu-dev#2745 的机器人(列表、设置、接入)。
 * 从 GroupMembersSection 拆出来:那个文件行数冻结。
 */
export function GroupSidePages({ page, chatId, groupName, snapshot, viewer, readOnly, folders, head, bodyStyle, errorLine, push, pop }: {
  page: 'folders' | BotPage
  chatId: string
  groupName: string | null
  snapshot: GroupCollabSnapshot | null
  viewer: { id: string | null; canManage: boolean }
  readOnly: boolean
  folders: ReturnType<typeof useGroupFolderDetails>
  head: (title: ReactNode, action?: ReactNode) => ReactNode
  bodyStyle: CSSProperties
  errorLine: ReactNode
  push: (page: BotPage) => void
  pop: () => void
}) {
  const { t } = useTranslation('messaging')
  const bots = useGroupBots(chatId)
  const identitiesById = useChatStoreSelect((store) => store.identitiesById)
  const aliases = useContactAliases()
  if (page === 'folders') {
    return <>
      {head(t('group.folders.title'))}
      <div style={bodyStyle}>
        {errorLine}
        <GroupFoldersPage key={chatId} chatId={chatId} mounts={folders.mounts} agents={snapshot?.agents ?? []}
          ownerId={viewer.id} readOnly={readOnly} onError={folders.setError} />
      </div>
    </>
  }
  const connect = (botId: string) => push(botPage(botId, true))
  if (page === 'bots') {
    return <GroupBotList chatId={chatId} bots={bots} viewer={viewer} head={head} bodyStyle={bodyStyle}
      nameOf={(userId) => (Object.hasOwn(identitiesById, userId) ? aliases[userId] || (identitiesById[userId]?.display_name ?? null) : null)}
      onOpen={(botId) => push(botPage(botId))} onConnect={connect} />
  }
  if (page.startsWith('bot-connect:')) return <GroupBotConnect chatId={chatId} bots={bots} botId={page.slice('bot-connect:'.length)} head={head} bodyStyle={bodyStyle} />
  return <GroupBotSettings groupName={groupName} bots={bots} botId={page.slice('bot:'.length)} viewer={viewer}
    head={head} bodyStyle={bodyStyle} onConnect={connect} onDeleted={pop} />
}
