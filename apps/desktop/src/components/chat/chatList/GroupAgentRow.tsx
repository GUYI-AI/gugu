import { IdentityDetail } from '@/components/IdentityDetail'
import type { KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentDisplayStatus } from '@gugu/core/shared/types/chat'
import { Avatar } from '@/components/Avatar'
import { AvatarUnread } from '@/components/AvatarUnread'
import { useAvatarIdentity } from '@/lib/avatarIdentity'
import { SelectionCheckbox } from '@/components/contacts/ContactSearch'
import { ListRow } from '@/components/ui/ListRow'
import { Menu, MenuItem } from '@/components/ui/Menu'
import { useAgentModelName } from '@/hooks/useAgentModelName'
import { useRowContextMenu } from '@/hooks/useRowContextMenu'
import { ONE_LIST_AVATAR_PX } from '@/lib/sidebarOneList'
import { ExternalLink, ListChecks } from '@/lib/icons'
import { menuTableLabel } from '../../menuTablePresentation'
import { groupAgentKey, type GroupAgentRow } from './groupAgentRows'
import type { ConversationSelection } from '../selection/useConversationSelection'

export function GroupAgentDetail({ agent }: { agent: GroupAgentRow }) {
  const model = useAgentModelName(agent.agentId)
  return <>{[agent.home.name, model].filter(Boolean).join(' · ')}</>
}

export function OtherGroups({ agent }: { agent: GroupAgentRow }) {
  const { t } = useTranslation('messaging')
  const count = agent.otherGroups.length
  return count ? <span title={agent.otherGroups.join(' · ')} className="ms-auto text-[length:var(--font-caption)] whitespace-nowrap text-[var(--muted-fg)] tabular-nums">{t('chatList.otherGroupCount', { count })}</span> : null
}

export function GroupSessionRow({ draggableAgent, agent, selection, status, focused, focus, navigate }: {
  draggableAgent?: boolean
  status?: AgentDisplayStatus
  agent: GroupAgentRow
  selection: ConversationSelection
  focused: boolean
  focus: (id: string) => void
  navigate: (event: KeyboardEvent<HTMLDivElement>, id: string, open: () => void) => void
}) {
  const { t } = useTranslation('messaging')
  const id = groupAgentKey(agent)
  const menu = useRowContextMenu()
  const picked = selection.has(id)
  const selected = selection.active ? picked : agent.lit
  const activate = (beside = false) => selection.active ? selection.toggle(id) : agent.open(beside)
  const identity = useAvatarIdentity(agent.agentId)
  const face = <AvatarUnread calls={0} news={agent.unread}>
    <Avatar name={agent.title} seed={agent.agentId} avatarUrl={identity?.avatar} size={ONE_LIST_AVATAR_PX} isAgent agentStatus={status} />
  </AvatarUnread>
  return <>
    <ListRow
      draggable={draggableAgent || undefined}
      data-drag-agent={draggableAgent ? agent.agentId : undefined}
      data-drag-name={draggableAgent ? agent.title : undefined}
      role="option" data-chat-row={id} selected={selected} aria-selected={selected}
      tabIndex={focused ? 0 : -1} onFocus={() => focus(id)} onClick={event => activate(event.ctrlKey || event.metaKey)}
      data-popup-open={menu.menuPos ? '' : undefined}
      onKeyDown={event => navigate(event, id, activate)} onContextMenu={selection.active ? undefined : menu.onContextMenu}
      leading={selection.active ? <span className="gg-batch-row-leading"><SelectionCheckbox checked={picked} />{face}</span> : face}
      title={<>{agent.title}<IdentityDetail id={agent.agentId} placement="list" /></>} emphasis={agent.unread} accessory={<OtherGroups agent={agent} />} subtitle={<GroupAgentDetail agent={agent} />} />
    {menu.menuPos && <Menu {...menu.menuPos} onClose={menu.closeMenu}>
      <MenuItem icon={<ListChecks size={15} />} onClick={() => { menu.closeMenu(); selection.enter(id) }}>{t('chatList.selectMany')}</MenuItem>
      {agent.openWindow && <MenuItem icon={<ExternalLink size={15} />} data-testid="group-agent-open-window"
        onClick={() => { menu.closeMenu(); agent.openWindow?.() }}>
        {menuTableLabel({ ns: 'session', key: 'screen.openInWindow' })}
      </MenuItem>}
    </Menu>}
  </>
}
