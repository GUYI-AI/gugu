import { useMobileShell } from '@/hooks/useMobileShell'
import { usePhoneProjectSessionFolder } from '@/mobile/chat/usePhoneProjectSessionFolder'
import { requestAddServerOnOpen } from '@/lib/addServerIntent'
import { UI_EVENTS } from '@/lib/uiEvents'
import type { FolderCardHeader } from '@renderer/features/projects/components/main-panel/project-folder-card'
import type { ShownFolder } from '@renderer/features/projects/components/main-panel/project-folders'
import { observer } from 'mobx-react-lite'
import type { ChatItem, GroupChatSettings } from '@gugu/core/shared/types/chat'
import { useTranslation } from 'react-i18next'
import { useAgentDisplayStatuses } from '@/hooks/useAgentDisplayStatus'
import { useChatStore } from '@/store/chatContext'
import { useProjectFolderStage } from '@renderer/features/projects/components/main-panel/project-folder-stage'
import { selectGroupCreationFolder } from '@renderer/features/sessions/group-agent-folder'
import { accountProjectsStore } from '@renderer/features/projects/stores/account-projects-store'
import { setComposerVerb } from '@/lib/composerVerbBridge'
import { GroupAvatarControl } from './GroupAvatarEditor'
import { GroupNameRow } from './GroupNameRow'

/** Both group information surfaces reuse the project card and its folder/attach state. */
export const GroupFolderHeader = observer(function GroupFolderHeader({ chat, name, settings, agents, memberIds, onRename, setAvatarUrl, onAvatarError, onClose }: {
  chat: ChatItem
  name: string | null
  settings: GroupChatSettings | null
  agents: number | null
  memberIds: readonly string[]
  onClose: () => void
  onRename: (name: string) => Promise<void>
  setAvatarUrl: (url: string | null) => void
  onAvatarError: (error: string | null) => void
}) {
  const { t } = useTranslation('messaging')
  const { identitiesById } = useChatStore('identitiesById')
  const agentIds = memberIds.filter((id) => identitiesById[id]?.type === 'agent')
  const statuses = useAgentDisplayStatuses(agentIds)
  const running = agents !== null && agentIds.length === agents && agentIds.every((id) => statuses[id] !== undefined)
    ? agentIds.filter((id) => statuses[id] === 'working').length : null
  const shownName = name ?? t('group.settings.groupFallback')
  const mobile = useMobileShell()
  const onChosen = (folder: ShownFolder) => {
    const deviceId = folder.deviceId ?? accountProjectsStore.localDeviceId
    if (!deviceId) return
    selectGroupCreationFolder(chat.id, { deviceId, projectId: folder.projectId, workspaceId: folder.workspaceId, path: folder.path })
    if (mobile) window.dispatchEvent(new CustomEvent(UI_EVENTS.createAgentInGroup, { detail: { chatId: chat.id } }))
    else setComposerVerb(chat.id, 'task', undefined, { name: shownName, joinable: true, inGroup: true })
    onClose()
  }
  const header = {
    onClose, chatId: chat.id, name: shownName, agentCount: agents, runningCount: running,
    avatar: <GroupAvatarControl chatId={chat.id} name={shownName} settings={settings} size={44}
      setAvatarUrl={setAvatarUrl} onError={onAvatarError} />,
    title: <GroupNameRow card chat={chat} name={name} canEdit={settings?.can_manage === true} onCommit={onRename} />,
  }
  return <div className="mb-6 w-full min-w-0" data-testid="group-folder-header">
    {mobile ? <PhoneHeader header={header} onChosen={onChosen} /> : <DesktopHeader header={header} onChosen={onChosen} />}
  </div>
})

type HeaderProps = { header: FolderCardHeader & { chatId: string; name: string }; onChosen: (folder: ShownFolder) => void }
const DesktopHeader = observer(function DesktopHeader({ header, onChosen }: HeaderProps) {
  return useProjectFolderStage(header.chatId, { header, onChosen }).card
})
function PhoneHeader({ header, onChosen }: HeaderProps) {
  const folder = usePhoneProjectSessionFolder(header.chatId, { header, onChosen, onAddMachine: () => {
    requestAddServerOnOpen()
    window.dispatchEvent(new CustomEvent(UI_EVENTS.openSettings, { detail: { section: 'devices' } }))
  } })
  return folder?.inlineCard ?? null
}
