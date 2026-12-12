import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Avatar } from '@/components/Avatar'
import { Button } from '@/components/ui/Button'
import { ChevronRight, Users } from '@/lib/icons'
import { refreshFailure, useReplica } from '@/lib/replica'
import { readMemberRosterRevision } from '@/lib/accountRevisionCoordinator'
import { useRoomAuthorityRevision } from '@/hooks/useRoomAuthorityRevision'
import { useChatStore } from '@/store/chatContext'
import { orgAgentRooms, orgAgents, orgRoomActivity, workspaceScope, type OrgAgent, type OrgRoom } from './teamWorkspaceApi'
import { TeamRoomOpenButton } from './TeamRoomOpenButton'
import { WorkspacePanel, WorkspacePager, WorkspaceRead, WorkspaceRemoteSearch } from './TeamWorkspaceUi'
import { teamWorkspaceValue, useWorkspacePager, useWorkspaceSearch, workspaceErrorCode } from './teamWorkspaceUiModels'
import type { CurrentTeamContext } from '../../session/shared/team/types'
import type { WorkspaceAgentFilter } from './TeamWorkspaceOrganization'

export function TeamWorkspaceAgents({ context, filter, onClear }: { context: CurrentTeamContext; filter: WorkspaceAgentFilter | null; onClear: () => void }) {
  const { t } = useTranslation('teamWorkspace')
  const query = useWorkspaceSearch()
  const scope = JSON.stringify([filter?.ownerId, filter?.unitId, filter?.unassigned, query.search])
  const [selection, setSelection] = useState<{ scope: string; id: string } | null>(null)
  const selectedId = selection?.scope === scope ? selection.id : null
  const pager = useWorkspacePager(scope)
  const reading = useReplica(orgAgents, [...workspaceScope(context), filter?.ownerId ?? null, filter?.unitId ?? null,
    !!filter?.unassigned, query.search, pager.cursor])
  const value = teamWorkspaceValue(reading)
  const relevant = value?.rows.find(agent => agent.id === selectedId)
  useEffect(() => {
    if (!relevant && selection) setSelection(null)
  }, [selection, relevant])
  return <div className="gg-team-workspace-panes">
    <WorkspacePanel title={t('agents')} detail={filter ? t('currentScope', { name: filter.label }) : t('agentScope')}
      actions={filter && <Button size="sm" variant="ghost" onClick={onClear}>{t('clearScope')}</Button>}>
      <WorkspaceRemoteSearch state={query} placeholder={t('agentSearch')} />
      <WorkspaceRead reading={reading} empty={t('emptyAgents')} reset={pager.page > 1 ? pager.reset : undefined}>
        {list => <ul className="gg-team-workspace-list">{list.rows.map(agent => <li key={agent.id}>
          <Button size="sm" variant="ghost" aria-pressed={selectedId === agent.id} onClick={() => setSelection({ scope, id: agent.id })}>
            <Avatar size="sm" name={agent.name} seed={agent.id} avatarUrl={agent.avatar} isAgent />
            <span className="gg-team-workspace-label"><strong>{agent.name}</strong><small>{t('owner', { name: agent.owner_name })}</small></span>
            <ChevronRight aria-hidden="true" size={14} />
          </Button>
        </li>)}</ul>}
      </WorkspaceRead>
      <WorkspacePager pager={pager} value={value} />
    </WorkspacePanel>
    {relevant ? <AgentGroups key={relevant.id} context={context} agent={relevant} /> :
      <WorkspacePanel title={t('agents')} detail={t('selectAgent')}>{null}</WorkspacePanel>}
  </div>
}

function AgentGroups({ context, agent }: { context: CurrentTeamContext; agent: OrgAgent }) {
  const { t } = useTranslation('teamWorkspace')
  const [selected, setSelected] = useState<OrgRoom | null>(null)
  const [autoSelect, setAutoSelect] = useState(true), [lost, setLost] = useState(false)
  const { chats } = useChatStore('chats')
  const hidden = useMemo(() => new Set(chats.filter(chat => chat.hidden).map(chat => chat.id)), [chats])
  const pager = useWorkspacePager()
  const reading = useReplica(orgAgentRooms, [...workspaceScope(context), agent.id, pager.cursor])
  const value = teamWorkspaceValue(reading)
  const failure = workspaceErrorCode(refreshFailure(reading))
  useEffect(() => {
    if (!autoSelect || pager.page !== 1 || !value) return
    setAutoSelect(false)
    const visible = value.rows.filter(room => !hidden.has(room.id))
    if (visible.length === 1 && !value.next_cursor) setSelected(visible[0]!)
  }, [autoSelect, hidden, pager.page, value])
  useEffect(() => {
    if (failure === 'workspace_agent_unavailable' || (selected && hidden.has(selected.id))) {
      setSelected(null)
      setAutoSelect(false)
      setLost(true)
    }
  }, [failure, hidden, selected])
  function loseAccess() {
    setSelected(null)
    setAutoSelect(false)
    setLost(true)
  }
  return <WorkspacePanel focusTitle title={agent.name} detail={t('owner', { name: agent.owner_name })}>
    <h3>{t('group')}</h3>
    <WorkspaceRead reading={reading} empty={t('emptyRooms')} reset={pager.page > 1 ? pager.reset : undefined}>
      {page => {
        const visible = page.rows.filter(room => !hidden.has(room.id))
        if (!visible.length) return <p className="gg-team-workspace-state">{t('hiddenRooms')}</p>
        return <ul className="gg-team-workspace-list">{visible.map(room => <li key={room.id}>
          <Button size="sm" variant="ghost" onClick={() => { setSelected(room); setLost(false) }} aria-pressed={selected?.id === room.id}>
            <Users size={14} aria-hidden="true" /><span className="gg-team-workspace-label">{room.name || t('unnamedRoom')}</span>
          </Button>
        </li>)}</ul>
      }}
    </WorkspaceRead>
    <WorkspacePager pager={pager} value={value} />
    {lost && <p className="gg-team-workspace-state" role="alert">{t('roomChanged')}</p>}
    {value && selected && !hidden.has(selected.id) ? <RoomActivity key={selected.id} context={context} agentId={agent.id} room={selected} onAccessLost={loseAccess} /> :
      <p className="gg-team-workspace-state">{t('selectGroup')}</p>}
  </WorkspacePanel>
}

export function RoomActivity({ context, agentId, room, onAccessLost }: {
  context: CurrentTeamContext; agentId: string; room: OrgRoom; onAccessLost: () => void
}) {
  const { t, i18n } = useTranslation('teamWorkspace')
  const pager = useWorkspacePager()
  const args = [...workspaceScope(context), agentId, room.id, pager.cursor] as const
  const reading = useReplica(orgRoomActivity, [...args])
  const { subscribeAccountRevision } = useChatStore('subscribeAccountRevision')
  const reload = reading.state === 'unknown' ? noRefresh : reading.retry ?? noRefresh
  useRoomAuthorityRevision({ chatId: room.id, isRoom: true, sourceChatId: null, userId: context.member_identity_id,
    loadGroupCollab: reload, subscribeAccountRevision })
  // A definite removal closes the detail before any delayed transport read can
  // repaint its last good rows. Reacquiring the seat requires a new selection.
  useEffect(() => subscribeAccountRevision('chat_members_changed', operations => {
    for (const operation of operations) {
      const change = readMemberRosterRevision(operation.payload)
      if (change.chatId === room.id && change.left && (change.memberId === context.member_identity_id || change.memberId === agentId)) {
        onAccessLost()
        break
      }
    }
  }, () => {}), [agentId, context.member_identity_id, onAccessLost, room.id, subscribeAccountRevision])
  const failure = workspaceErrorCode(refreshFailure(reading))
  useEffect(() => {
    if (failure === 'workspace_room_unavailable' || failure === 'workspace_agent_unavailable') onAccessLost()
  }, [failure, onAccessLost])
  const value = teamWorkspaceValue(reading)
  const time = new Intl.DateTimeFormat(i18n.resolvedLanguage, { dateStyle: 'medium', timeStyle: 'short' })
  return <>
    <div className="gg-team-workspace-actions">
      <h3>{t('selectedRoom', { name: room.name || t('unnamedRoom') })}</h3>
      <Button size="sm" variant="ghost" onClick={() => { if (pager.page > 1) pager.reset(); else void reload() }}>{t('refresh')}</Button>
      <TeamRoomOpenButton key={JSON.stringify([context.member_identity_id, ...workspaceScope(context), agentId, room.id])}
        context={context} agentId={agentId} roomId={room.id} ready={value !== undefined} onAccessLost={onAccessLost} />
    </div>
    <p className="gg-team-workspace-state">{t('activityScope')}</p>
    <WorkspaceRead reading={reading} empty={t('emptyActivity')} reset={pager.page > 1 ? pager.reset : undefined}>
      {page => <ol className="gg-team-workspace-list">{page.rows.map(event => <li key={event.id}>
        <span className="gg-team-workspace-label">{t('posted')}</span>
        <time dateTime={event.occurred_at}>{time.format(new Date(event.occurred_at))}</time>
      </li>)}</ol>}
    </WorkspaceRead>
    <WorkspacePager pager={pager} value={value} />
  </>
}
async function noRefresh() { /* No result exists to refresh yet. */ }
