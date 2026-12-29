import type { KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { AgentFace } from '@/components/AgentFace'
import { SelectionCheckbox } from '@/components/contacts/ContactSearch'
import { ListRow } from '@/components/ui/ListRow'
import { Menu, MenuItem } from '@/components/ui/Menu'
import { useAgentModelName } from '@/hooks/useAgentModelName'
import { useRowContextMenu } from '@/hooks/useRowContextMenu'
import { ONE_LIST_AVATAR_PX } from '@/lib/sidebarOneList'
import { ListChecks } from '@/lib/icons'
import { groupAgentKey, type GroupAgentRow } from './groupAgentRows'
import type { ConversationSelection } from '../selection/useConversationSelection'

export function GroupAgentDetail({ agent }: { agent: GroupAgentRow }) {
  const model = useAgentModelName(agent.agentId)
  return <>{[agent.home.name, model].filter(Boolean).join(' · ')}</>
}

export function OtherGroups({ agent }: { agent: GroupAgentRow }) {
  const { t } = useTranslation('messaging')
  const count = agent.otherGroups.length
  return count ? <span title={agent.otherGroups.join(' · ')} className="text-xs text-[var(--muted-fg)]">{t('chatList.otherGroupCount', { count })}</span> : null
}

export function GroupSessionRow({ agent, selection, focused, focus, navigate }: {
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
  const face = <AgentFace agentUserId={agent.agentId} name={agent.title} size={ONE_LIST_AVATAR_PX} />
  return <>
    <ListRow role="option" data-chat-row={id} selected={selected} aria-selected={selected}
      tabIndex={focused ? 0 : -1} onFocus={() => focus(id)} onClick={event => activate(event.ctrlKey || event.metaKey)}
      onKeyDown={event => navigate(event, id, activate)} onContextMenu={selection.active ? undefined : menu.onContextMenu}
      leading={selection.active ? <span className="gg-batch-row-leading"><SelectionCheckbox checked={picked} />{face}</span> : face}
      title={agent.title} emphasis={agent.unread} accessory={<OtherGroups agent={agent} />} subtitle={<GroupAgentDetail agent={agent} />} />
    {menu.menuPos && <Menu {...menu.menuPos} onClose={menu.closeMenu}>
      <MenuItem icon={<ListChecks size={15} />} onClick={() => { menu.closeMenu(); selection.enter(id) }}>{t('chatList.selectMany')}</MenuItem>
    </Menu>}
  </>
}
