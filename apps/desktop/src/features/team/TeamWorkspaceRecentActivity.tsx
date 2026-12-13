import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { useBackLayer } from '@/components/ui/sheetStack'
import { useChatStore } from '@/store/chatContext'
import { retryOf, useReplica } from '@/lib/replica'
import type { CurrentTeamContext } from '../../session/shared/team/types'
import { TeamDialog } from './TeamPrimitives'
import { ActivityDepartmentPath } from './ActivityDepartmentPath'
import { useActivityDepartmentPath, type ActivityDepartmentSelection } from './useActivityDepartmentPath'
import { Departments } from './TeamWorkspaceDepartments'
import { RoomActivity } from './TeamWorkspaceAgents'
import { orgAgents, orgRecentActivity, workspaceScope, type OrgAgent, type OrgDepartment, type OrgRecentDays, type OrgRecentPost } from './teamWorkspaceApi'
import { WorkspacePanel, WorkspacePager, WorkspaceRead, WorkspaceRemoteSearch } from './TeamWorkspaceUi'
import { teamWorkspaceValue, useWorkspacePager, useWorkspaceSearch, type WorkspacePagerHistory } from './teamWorkspaceUiModels'

export function TeamWorkspaceRecentActivity({ context }: { context: CurrentTeamContext }) {
  const { t } = useTranslation('teamWorkspace')
  const [unit, setUnit] = useState<ActivityDepartmentSelection | null>(null), [agent, setAgent] = useState<OrgAgent | null>(null)
  const [days, setDays] = useState<OrgRecentDays>(7)
  const [selector, setSelector] = useState<'unit' | 'agent' | null>(null)
  const departmentTrigger = useRef<HTMLButtonElement>(null)
  const departmentLabel = unit?.unit.name || t('allDepartments')
  const checkedLabel = unit?.checkedPath ? t('verifiedActivityDepartment', { path: unit.checkedPath }) : undefined
  const close = () => setSelector(null)
  useBackLayer(close, selector !== null)
  return <>
    <WorkspacePanel title={t('recentActivity')} detail={t('recentScope')}>
      <div className="gg-team-workspace-actions">
        <Button ref={departmentTrigger} variant="secondary" size="sm" aria-label={t('activityDepartmentFilter', { name: departmentLabel })}
          onClick={() => setSelector('unit')}>{departmentLabel}</Button>
        {checkedLabel && <span className="gg-team-muted break-all">{checkedLabel}</span>}
        <Button variant="secondary" size="sm" onClick={() => setSelector('agent')}>{agent?.name || t('allAgents')}</Button>
        <label>{t('activityWindow')} <select className="gg-team-workspace-input gg-team-window" value={days}
          onChange={event => setDays(event.target.value === '1' ? 1 : event.target.value === '30' ? 30 : 7)}>
          <option value="1">{t('day1')}</option><option value="7">{t('day7')}</option><option value="30">{t('day30')}</option>
        </select></label>
      </div>
      <RecentResults key={JSON.stringify([unit?.unit.id, agent?.id, days])} context={context} unitId={unit?.unit.id ?? null} agentId={agent?.id ?? null} days={days} />
    </WorkspacePanel>
    {selector === 'unit' && <DepartmentFilter context={context} close={close} returnFocus={() => departmentTrigger.current} onChoose={value => { setUnit(value); setAgent(null); close() }} />}
    {selector === 'agent' && <AgentFilter context={context} unit={unit?.unit ?? null} close={close} onChoose={value => { setAgent(value); close() }} />}
  </>
}

type DepartmentView = { search: string; page: WorkspacePagerHistory }
type DepartmentStep = { unit: OrgDepartment; origin: DepartmentView }

function DepartmentFilter({ context, close, onChoose, returnFocus }: {
  context: CurrentTeamContext; close: () => void; onChoose: (unit: ActivityDepartmentSelection | null) => void; returnFocus: () => HTMLElement | null
}) {
  const { t } = useTranslation('teamWorkspace')
  const [path, setPath] = useState<DepartmentStep[]>([])
  const [restored, setRestored] = useState<DepartmentView | null>(null)
  const query = useWorkspaceSearch(), { search } = query
  const step = path.at(-1), parent = step?.unit
  const { heading, focusLevel, requestLevel, restoreRow } = useDepartmentPickerFocus(path)
  useLayoutEffect(() => {
    // Departments keeps the initial pager at mount; don't replay the same cursor when
    // a subsequent user search returns to this term (or to the unfiltered view).
    if (restored) setRestored(null)
  }, [restored])
  function browse(unit: OrgDepartment, page: WorkspacePagerHistory) {
    requestLevel()
    setRestored(null)
    setPath(old => [...old, { unit, origin: { search, page } }])
    query.clear()
  }
  function back() {
    if (!step) return
    requestLevel(step.unit.id)
    setRestored(step.origin)
    setPath(old => old.slice(0,-1))
    query.restore(step.origin.search)
  }
  useBackLayer(back, step !== undefined)
  const { inspect, preview, obsoleteRevision } = useActivityDepartmentPath(context, heading, onChoose)
  const blocked = query.pending || query.composing
  const level = search ? t('activityDepartmentSearchResults') : t('activityDepartmentLevel', { name: parent?.name ?? t('organizationRoot') })

  return <TeamDialog title={t('chooseUnit')} onClose={close} finalFocus={returnFocus}>
    <div inert={preview !== null} hidden={preview !== null} className={preview ? undefined : 'gg-team-workspace-branch'}>
    <p>{t('activityDepartmentHint')}</p>
    <h3 ref={heading} tabIndex={-1}>{level}</h3>
    <WorkspaceRemoteSearch state={query} placeholder={t('searchActivityDepartments')} />
    <div className="gg-team-workspace-actions">
      <Button size="sm" variant="ghost" onClick={() => onChoose(null)}>{t('allDepartments')}</Button>
      {step && <Button size="sm" variant="ghost" aria-label={step.origin.search
        ? t('activityDepartmentBackSearch') : t('activityDepartmentBack', { name: path.at(-2)?.unit.name ?? t('organizationRoot') })}
        onClick={back}>{t('back')}</Button>}
    </div>
    <Departments key={JSON.stringify([parent?.id, search])} context={context} parent={search ? null : parent?.id ?? null} search={search}
      onOpen={browse} picker={{ pick: item => onChoose({ unit: item }), blocked, isSettled: query.isSettled,
        inspect: search ? inspect : undefined, obsoleteRevision, initialPage: restored?.search === search ? restored.page : undefined,
        rowRef: restoreRow, focusBeforeRetry: focusLevel }}
      renderEnd={item => <Button size="sm" variant="ghost" aria-label={t('selectActivityDepartment', { name: item.name })}
        disabled={blocked} onClick={() => { if (query.isSettled()) onChoose({ unit: item }) }}>{t('choose')}</Button>} />
    </div>
    {preview && <ActivityDepartmentPath preview={preview} />}
  </TeamDialog>
}

function useDepartmentPickerFocus(path: DepartmentStep[]) {
  const heading = useRef<HTMLHeadingElement>(null)
  const focusAfterNavigation = useRef(false), targetRow = useRef<{ id: string } | null>(null)
  const focusLevel = useCallback(() => heading.current?.focus(), [])
  function requestLevel(row?: string) {
    focusAfterNavigation.current = true
    targetRow.current = row ? { id: row } : null
  }
  useLayoutEffect(() => {
    if (!focusAfterNavigation.current) return
    focusAfterNavigation.current = false
    focusLevel()
  }, [focusLevel, path])
  const restoreRow = useCallback((unit: OrgDepartment, button: HTMLButtonElement | null) => {
    const requested = targetRow.current
    if (!button || requested?.id !== unit.id) return
    // Re-entering a page replaces the list. The level heading is the stable stop until
    // its actual row returns; don't take focus back if the person has already moved it.
    queueMicrotask(() => {
      if (!button.isConnected || targetRow.current !== requested) return
      targetRow.current = null
      if (document.activeElement === heading.current) button.focus()
    })
  }, [])
  return { heading, focusLevel, requestLevel, restoreRow }
}

function AgentFilter({ context, unit, close, onChoose }: {
  context: CurrentTeamContext; unit: OrgDepartment | null; close: () => void; onChoose: (agent: OrgAgent | null) => void
}) {
  const { t } = useTranslation('teamWorkspace')
  const query = useWorkspaceSearch(), { search } = query
  return <TeamDialog title={t('selectAgent')} onClose={close}>
    <WorkspaceRemoteSearch state={query} placeholder={t('agentSearch')} />
    <Button size="sm" variant="ghost" onClick={() => onChoose(null)}>{t('allAgents')}</Button>
    <AgentFilterResults key={search} context={context} unitId={unit?.id ?? null} query={search} onChoose={onChoose} />
  </TeamDialog>
}

function AgentFilterResults({ context, unitId, query, onChoose }: {
  context: CurrentTeamContext; unitId: string | null; query: string; onChoose: (agent: OrgAgent) => void
}) {
  const { t } = useTranslation('teamWorkspace')
  const pager = useWorkspacePager()
  const reading = useReplica(orgAgents, [...workspaceScope(context), null, unitId, false, query, pager.cursor])
  return <>
    <WorkspaceRead reading={reading} empty={t('emptyAgents')} reset={pager.page > 1 ? pager.reset : undefined}>
      {page => <ul className="gg-team-workspace-list">{page.rows.map(agent => <li key={agent.id}>
        <Button size="sm" variant="ghost" onClick={() => onChoose(agent)}><span className="gg-team-workspace-label">{agent.name}
          <small>{t('owner', { name: agent.owner_name })}</small></span></Button>
      </li>)}</ul>}
    </WorkspaceRead>
    <WorkspacePager pager={pager} value={teamWorkspaceValue(reading)} />
  </>
}

function RecentResults({ context, unitId, agentId, days }: {
  context: CurrentTeamContext; unitId: string | null; agentId: string | null; days: OrgRecentDays
}) {
  const { t, i18n } = useTranslation('teamWorkspace')
  const [opened, open] = useState<OrgRecentPost | null>(null)
  const [lost, setLost] = useState(false)
  const pager = useWorkspacePager()
  const reading = useReplica(orgRecentActivity, [...workspaceScope(context), unitId, agentId, days, pager.cursor])
  const value = teamWorkspaceValue(reading)
  const { chats } = useChatStore('chats')
  const hidden = useMemo(() => new Set(chats.filter(chat => chat.hidden).map(chat => chat.id)), [chats])
  const selected = opened && !hidden.has(opened.room_id) ? value?.rows.find(post => post.id === opened.id) : undefined
  useEffect(() => {
    if (opened && (hidden.has(opened.room_id) || (value && !selected))) {
      open(null)
      setLost(true)
    }
  }, [hidden, opened, selected, value])
  const time = new Intl.DateTimeFormat(i18n.resolvedLanguage, { dateStyle: 'medium', timeStyle: 'short' })
  return <>
    <div className="gg-team-workspace-actions">
      <Button size="sm" variant="ghost" onClick={pager.page > 1 ? pager.reset : retryOf(reading)}
        disabled={reading.state === 'unknown'}>{t('refresh')}</Button>
    </div>
    <WorkspaceRead reading={reading} empty={t('emptyRecent')} reset={pager.page > 1 ? pager.reset : undefined}>
      {page => {
        const visible = page.rows.filter(event => !hidden.has(event.room_id))
        if (!visible.length) return <p className="gg-team-workspace-state">{t('hiddenPage')}</p>
        return <ol className="gg-team-workspace-list">{visible.map(event => <li key={event.id}>
          <Button size="sm" variant="ghost" aria-pressed={selected?.id === event.id} onClick={() => { open(event); setLost(false) }}>
            <span className="gg-team-workspace-label"><strong>{event.agent_name} · {event.room_name || t('unnamedRoom')}</strong><small>{t('posted')} · {t('viewGroupActivity')}</small></span>
            <time dateTime={event.occurred_at}>{time.format(new Date(event.occurred_at))}</time>
          </Button>
        </li>)}</ol>
      }}
    </WorkspaceRead>
    <WorkspacePager pager={pager} value={value} />
    {lost && <p className="gg-team-workspace-state" role="alert">{t('roomChanged')}</p>}
    {selected && <RoomActivity key={selected.room_id + selected.agent_id} context={context}
      agentId={selected.agent_id} room={{ id: selected.room_id, name: selected.room_name }} onAccessLost={() => { open(null); setLost(true) }} />}
  </>
}
