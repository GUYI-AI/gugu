import type { ChatItem, GroupChatSettings } from '@gugu/core/shared/types/chat'
import { useTranslation } from 'react-i18next'
import { useAgentDisplayStatuses } from '@/hooks/useAgentDisplayStatus'
import { useChatStore } from '@/store/chatContext'
import { DetailsHero } from '../details/DetailsParts'
import { GroupAvatarControl } from './GroupAvatarEditor'
import { GroupNameInlineEdit } from './GroupNameInlineEdit'

/** The head of both group information surfaces: avatar (managers change it), name (managers rename it), its agents. */
export function GroupHeader({ chat, name, settings, agents, memberIds, onRename, setAvatarUrl, onAvatarError }: {
  chat: ChatItem
  name: string | null
  settings: GroupChatSettings | null
  agents: number | null
  memberIds: readonly string[]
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
  return <div className="w-full min-w-0" data-testid="group-header">
    <DetailsHero
      avatar={<GroupAvatarControl chatId={chat.id} name={shownName} settings={settings} size={64} setAvatarUrl={setAvatarUrl} onError={onAvatarError} />}
      name={<GroupNameInlineEdit hero name={name} canEdit={settings?.can_manage === true} onCommit={onRename} />}
      sub={agents !== null && running !== null ? t('group.header.agents', { agents, running }) : undefined} />
  </div>
}
