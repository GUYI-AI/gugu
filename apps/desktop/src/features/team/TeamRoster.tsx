import { formatCalendarDate } from '@gugu/session-shared/format'
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { useAuth } from '@/store/auth'
import { Avatar } from '@/components/Avatar'
import { Button } from '@/components/ui/Button'
import { Field } from '@/components/ui/Field'
import { PaneEmptyState } from '@/components/ui/PaneEmptyState'
import { RefreshFailed } from '@/components/ui/RefreshFailed'
import { SearchField } from '@/components/ui/SearchField'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { Unknown } from '@/components/ui/Unknown'
import { InfoTooltip } from '@/components/ui/Popover'
import { Mail, UserPlus, Users } from '@/lib/icons'
import { refreshTag, useReplica, valueOf, type Reading } from '@/lib/replica'
import { TeamApiError } from './errors'
import { useTeamApi, useTeamSession } from './context'
import { AgentStatusBar, MemberUsage, RosterMemberDrawer, RosterPager } from './TeamRosterParts'
import { DepartmentChoices, RosterFilterControl } from './TeamRosterFilters'
import { TeamCheckbox, TeamDialog, TeamReadingState } from './TeamPrimitives'
import { CapDialog } from './TeamCredits'
import { TeamInviteDialog } from './TeamInviteDialog'
import { TeamMemberCommandDialog, TeamMemberMenu, type TeamMemberCommand } from './TeamMembers'
import { TEAM, teamDepartments, teamRosterPage, teamSeatForegroundActivity, teamSeatUsage } from './replicas'
import { memberActivityLabel, nextMemberActivityTick } from './foregroundActivity'
import { useTeamCommandKey } from './operations'
import { teamErrorCopy, teamRoleLabel } from './copy'
import type { CurrentTeamContext, TeamMember, TeamMemberUsage } from './types'
import { departmentPath, type ActiveSeat, type Assignment, type Department, type RosterFilter, type RosterPage, type RosterSeat, type RosterTab } from './organization'

export type DrawerChange = (close: (() => void) | null) => void
const TABS = ['active', 'pending', 'disabled'] as const
const capLimit = 100
type SelectedSeat = { id: string; name: string }
type Explicit = { member_ids: string[] }
type AllFiltered = { filter: RosterFilter; expected_count: number }
type MoveRequest = (Explicit | AllFiltered) & { revision: number; currentUnit?: string | null; name?: string }

export function TeamRoster(props: { phone?: boolean; onDrawerChange?: DrawerChange }) {
  const { user } = useAuth(), session = useTeamSession()
  if (session.status !== 'ready' || !session.context) return null
  return <RosterContent key={`${user?.id}:${session.context.team_id}:${session.context.role}`} context={session.context} {...props} />
}

function RosterContent({ context, phone = false, onDrawerChange }: { context: CurrentTeamContext; phone?: boolean; onDrawerChange?: DrawerChange }) {
  const [query, setQuery] = useState(''), search = useDeferredValue(query.trim().normalize())
  const [filter, setFilter] = useState<RosterFilter>({}), [tab, setTab] = useState<RosterTab>('active')
  const [pageState, setPageState] = useState({ page: 1, search: '' }), page = pageState.search === search ? pageState.page : 1
  const view = useRosterReads(context, phone, tab, filter, query, search, page)
  const selection = useRosterSelection(view)
  const dialogs = useRosterDialogs()
  const drawer = useRosterDrawer(view.activeRows, onDrawerChange)
  const scroll = useRef<HTMLDivElement | null>(null)
  const choosePage = (next: number) => {
    setPageState({ page: next, search })
    drawer.setMember(null)
    if (scroll.current) scroll.current.scrollTop = 0
  }
  const { data, size } = view
  useEffect(() => {
    if (!data || data.total_count > (page - 1) * size || page <= 1) return
    setPageState({ page: Math.max(1, Math.ceil(data.total_count / size)), search })
  }, [data, page, size, search])
  const resetList = () => { choosePage(1); selection.clear(); dialogs.setError(''); dialogs.setStatus('') }
  const refreshRoster = async () => { await refreshTeam(); selection.clear() }
  return <div className="gg-team-page gg-team-roster" data-testid="team-page" data-section="members" data-phone={phone || undefined}>
    <RosterToolbar view={view} query={query} filter={filter} changeTab={next => { setTab(next); resetList() }}
      changeSearch={next => { setQuery(next); resetList() }} changeFilter={next => { setFilter(next); resetList() }} />
    <RosterBulkBar view={view} selection={selection} dialogs={dialogs} />
    <RosterFeedback view={view} selection={selection} dialogs={dialogs} />
    <RosterTable view={view} selection={selection} dialogs={dialogs} drawer={drawer} filter={filter} search={search}
      scroll={scroll} refreshRoster={refreshRoster} />
    <RosterPager page={page} size={size} total={data?.total_count} onPage={choosePage} />
    <RosterDrawer view={view} drawer={drawer} dialogs={dialogs} />
    <RosterDialogs view={view} dialogs={dialogs} refreshRoster={refreshRoster} />
  </div>
}

const refreshTeam = () => refreshTag(TEAM)

function activeRosterFilter(tab: RosterTab, filter: RosterFilter, search: string): RosterFilter {
  if (tab !== 'active') return {}
  return {
    ...(filter.unit_ids?.length ? { unit_ids: filter.unit_ids } : {}),
    ...(filter.include_unassigned ? { include_unassigned: true } : {}),
    ...(filter.roles?.length ? { roles: filter.roles } : {}),
    ...(search ? { query: search } : {}),
  }
}

function useRosterReads(context: CurrentTeamContext, phone: boolean, tab: RosterTab, filter: RosterFilter, query: string, search: string, page: number) {
  const admin = context.role !== 'member', size = phone ? 8 : 10
  const teamArgs = [context.team_id, context.membership_revision] as const
  const liveFilter = activeRosterFilter(tab, filter, search)
  const directory = useReplica(teamRosterPage, [...teamArgs, { tab, filter: liveFilter, page, pageSize: size, viewer: context.role }])
  const departments = useReplica(teamDepartments, [...teamArgs])
  const data = valueOf(directory), tree = valueOf(departments)
  const [tabCounts, setTabCounts] = useState<RosterPage['tab_counts']>()
  const currentCounts = data?.tab_counts ?? tabCounts
  useEffect(() => { if (data) setTabCounts(data.tab_counts) }, [data])
  const rows = data?.rows ?? [], nodes = tree?.nodes ?? []
  const stable = query.trim().normalize() === search
  const activeRows = rows.filter((row): row is ActiveSeat => row.state === 'active')
  const canSelect = admin && stable && tab === 'active' && directory.state === 'value' && !directory.error
  const seats = useRosterSeatReads(context, admin, stable, tab, activeRows)
  return { context, phone, admin, tab, size, liveFilter, directory, departments, data, tree, currentCounts, rows, nodes, activeRows, canSelect, ...seats }
}
type RosterReads = ReturnType<typeof useRosterReads>

function useRosterSeatReads(context: CurrentTeamContext, admin: boolean, stable: boolean, tab: RosterTab, activeRows: ActiveSeat[]) {
  const { t, i18n } = useTranslation('team')
  const teamArgs = [context.team_id, context.membership_revision] as const
  const ids = activeRows.map(row => row.id).sort()
  const usageReading = useReplica(teamSeatUsage, admin && stable && ids.length ? [...teamArgs, context.role, ids] : null)
  const usage = valueOf(usageReading)?.members
  const recentReading = useReplica(teamSeatForegroundActivity, stable && tab === 'active' && ids.length ? [...teamArgs, ids] : null)
  const recent = valueOf(recentReading), recentNow = useMemberActivityClock(recent)
  const recentLabel = (member: string) => {
    const label = memberActivityLabel(recent?.[member], recentNow)
    switch (label.kind) {
      case 'missing': return '—'
      case 'online': return t('memberRecentOnline')
      case 'minutes': return t('memberRecentMinutes', { count: label.count })
      case 'hours': return t(label.count === 1 ? 'memberRecentHour' : 'memberRecentHours', { count: label.count })
      case 'yesterday': return t('memberRecentYesterday')
      case 'date': return formatCalendarDate(label.date, i18n.resolvedLanguage ?? 'en-US', { includeTime: false, now: new Date(recentNow) })
    }
  }
  return { usageReading, recentReading, recentLabel, memberUsage: (row: ActiveSeat) => usage?.find(value => value.member_id === row.id) }
}

function useRosterSelection({ activeRows, data, canSelect }: RosterReads) {
  const [selected, setSelected] = useState<Map<string, SelectedSeat>>(() => new Map())
  const [all, setAll] = useState<AllFiltered | null>(null)
  const allCurrent = all !== null && all.expected_count === data?.total_count
  const hasUpdates = all !== null && data !== undefined && !allCurrent
  const pageSelected = activeRows.length > 0 && (all !== null || activeRows.every(member => selected.has(member.id)))
  const selectCount = all?.expected_count ?? selected.size
  const clear = () => { setSelected(new Map()); setAll(null) }
  const select = (members: ActiveSeat[], checked: boolean) => {
    if (!canSelect) return
    // A complete filtered set is an intent, not a partial list. Unchecking leaves that intent entirely.
    if (all) { clear(); return }
    setSelected(previous => {
      const next = new Map(previous)
      for (const member of members) { if (checked) next.set(member.id, { id: member.id, name: member.name }); else next.delete(member.id) }
      return next
    })
  }
  return { selected, all, setAll, allCurrent, hasUpdates, pageSelected, selectCount, clear, select }
}
type RosterSelection = ReturnType<typeof useRosterSelection>

function useRosterDialogs() {
  const [editingFiltered, setEditingFiltered] = useState<AllFiltered | null>(null)
  const [editing, setEditing] = useState<SelectedSeat[] | null>(null), [moving, setMoving] = useState<MoveRequest | null>(null)
  const [command, setCommand] = useState<{ member: TeamMember; action: TeamMemberCommand } | null>(null)
  const [inviteEmail, setInviteEmail] = useState(''), [inviting, setInviting] = useState<string | null>(null)
  const [error, setError] = useState(''), [status, setStatus] = useState('')
  const startsInvitation = (email: string) => {
    setError('')
    if (email.trim()) setInviting(email.trim())
  }
  return { editingFiltered, setEditingFiltered, editing, setEditing, moving, setMoving, command, setCommand,
    inviteEmail, setInviteEmail, inviting, setInviting, error, setError, status, setStatus, startsInvitation }
}
type RosterDialogState = ReturnType<typeof useRosterDialogs>

function useRosterDrawer(activeRows: ActiveSeat[], onDrawerChange?: DrawerChange) {
  const [member, setMember] = useState<string | null>(null)
  const focusRow = useRef<HTMLTableRowElement | null>(null)
  const seat = activeRows.find(row => row.id === member), open = Boolean(seat)
  const close = useCallback(() => { setMember(null); focusRow.current?.focus() }, [])
  useLayoutEffect(() => {
    if (!open) return
    onDrawerChange?.(close)
    return () => onDrawerChange?.(null)
  }, [open, close, onDrawerChange])
  return { seat, close, setMember, show: (row: HTMLTableRowElement, id: string) => { focusRow.current = row; setMember(id) } }
}
type RosterDrawerState = ReturnType<typeof useRosterDrawer>

function RosterToolbar({ view, query, filter, changeTab, changeSearch, changeFilter }: {
  view: RosterReads; query: string; filter: RosterFilter; changeTab: (next: RosterTab) => void
  changeSearch: (next: string) => void; changeFilter: (next: RosterFilter) => void
}) {
  const { t, i18n } = useTranslation('team')
  const { admin, tab, currentCounts, nodes, phone, tree } = view
  const fmt = new Intl.NumberFormat(i18n.resolvedLanguage)
  return <div className="gg-team-toolbar gg-team-roster-toolbar" data-no-tabs={!admin}>
    {admin && <SegmentedTabs value={tab} onChange={changeTab} ariaLabel={t('memberList')}
      items={TABS.map(value => ({ value, label: `${t(value === 'pending' ? 'invited' : value)} ${currentCounts?.[value] === undefined ? '…' : fmt.format(currentCounts[value]!)}` }))} />}
    {tab === 'active' && <div className="gg-team-roster-filters">
      <SearchField maxLength={254} placeholder={t(admin ? 'searchNameNumberOrEmail' : 'searchNameOrNumber')} value={query} onChange={event => changeSearch(event.target.value)} />
      <RosterFilterControl kind="department" filter={filter} nodes={nodes} onChange={changeFilter} phone={phone} disabled={!tree} />
      <RosterFilterControl kind="role" filter={filter} onChange={changeFilter} phone={phone} />
    </div>}
  </div>
}

type RosterSurfaceProps = { view: RosterReads; selection: RosterSelection; dialogs: RosterDialogState }

function filteredSelectionOffer({ canSelect, data, liveFilter }: RosterReads, { all, pageSelected, selected }: RosterSelection): AllFiltered | undefined {
  if (!canSelect || all || !pageSelected || !data || data.total_count <= selected.size) return
  return { filter: liveFilter, expected_count: data.total_count }
}

function RosterBulkBar({ view, selection, dialogs }: RosterSurfaceProps) {
  const { t, i18n } = useTranslation('team')
  const { admin, tab, canSelect, data, tree, phone, activeRows } = view
  const { selected, all, setAll, allCurrent, pageSelected, selectCount, clear, select } = selection
  if (!admin || tab !== 'active' || selectCount === 0) return null
  const withinLimit = all ? allCurrent : selectCount <= capLimit
  const offer = filteredSelectionOffer(view, selection)
  const fmt = new Intl.NumberFormat(i18n.resolvedLanguage)
  return <div className="gg-team-bulk" role="group" aria-label={t('memberActions')}>
    {phone && <TeamCheckbox checked={pageSelected} indeterminate={!pageSelected} onChange={checked => select(activeRows, checked)}
      disabled={!canSelect || activeRows.length === 0} label={t('selectPage')} />}
    <strong>{t('selectedCount', { count: selectCount })}</strong>
    {offer && <Button size="sm" variant="ghost" onClick={() => {
      setAll(offer); dialogs.setError('')
    }}>{t('selectFiltered', { number: fmt.format(offer.expected_count) })}</Button>}
    {canSelect && withinLimit && <Button size="sm" variant="ghost" onClick={() => {
      if (all) dialogs.setEditingFiltered(all); else dialogs.setEditing([...selected.values()])
    }} aria-label={t('setCap')}>{t('setCapShort')}</Button>}
    {!all && selectCount > capLimit && <span>{t('bulkTooMany')}</span>}
    {withinLimit && data && tree && canSelect && <Button size="sm" variant="ghost" onClick={() => dialogs.setMoving({
      ...(all ?? { member_ids: [...selected.keys()].sort() }), revision: data.organization_revision,
    })}>{t('assignDepartment')}</Button>}
    <Button size="sm" variant="ghost" className="gg-team-clear-selection" onClick={clear}>{t('clearSelection')}</Button>
  </div>
}

function RosterFeedback({ view, selection, dialogs }: RosterSurfaceProps) {
  const { t } = useTranslation('team')
  const { departments, directory, admin, tab, usageReading, recentReading } = view
  const { error, status } = dialogs
  return <>
    {(error || selection.hasUpdates) && <p role="alert" className="gg-team-error">{error || t('selectionChanged')}</p>}
    {status && <p role="status" className="gg-team-status">{status}</p>}
    <RefreshFailed reading={departments} />{directory.state === 'value' && <RefreshFailed reading={directory} />}
    {admin && tab === 'active' && <RefreshFailed reading={usageReading} />}
    {tab === 'active' && <RefreshFailed reading={recentReading} />}
  </>
}

type RosterRowActions = RosterSurfaceProps & { drawer: RosterDrawerState; refreshRoster: () => Promise<void> }

function RosterTable({ view, selection, dialogs, drawer, filter, search, scroll, refreshRoster }: RosterRowActions & {
  filter: RosterFilter; search: string; scroll: RefObject<HTMLDivElement | null>
}) {
  const { tab, admin, data, directory, rows } = view
  const colCount = tab === 'active' ? admin ? 7 : 5 : 3
  return <div className="gg-team-table-scroll" ref={scroll}>
    <table className="gg-team-table" data-tab={tab}>
      <RosterHeader view={view} selection={selection} />
      <tbody aria-busy={!data && directory.state === 'unknown'}>
        {tab === 'pending' && admin && <RosterInvitationRow colCount={colCount} dialogs={dialogs} />}
        {!data && directory.state === 'unknown' && Array.from({ length: 6 }, (_, index) => <tr key={index} aria-hidden="true">
          {Array.from({ length: colCount }, (_, column) => <td key={column}><Unknown className="h-4 w-12 max-w-full" /></td>)}
        </tr>)}
        {rows.map(row => <RosterBodyRow key={row.id} row={row} view={view} selection={selection} dialogs={dialogs} drawer={drawer} refreshRoster={refreshRoster} />)}
      </tbody>
    </table>
    <RosterTableStatus view={view} filter={filter} search={search} startsInvitation={dialogs.startsInvitation} />
  </div>
}

function RosterHeader({ view, selection }: Pick<RosterSurfaceProps, 'view' | 'selection'>) {
  const { t } = useTranslation('team')
  const { tab, admin, activeRows, canSelect } = view
  const { pageSelected, selected, select } = selection
  return <thead><tr>
    {tab === 'active' && admin && <th className="gg-team-select"><TeamCheckbox checked={pageSelected}
      indeterminate={!pageSelected && activeRows.some(member => selected.has(member.id))} disabled={!canSelect || activeRows.length === 0}
      label={t('selectPage')} onChange={checked => select(activeRows, checked)} /></th>}
    <th>{t(tab === 'pending' ? 'email' : 'memberList')}</th>
    {tab === 'active' ? <>
      <th className="gg-team-dept-column">{t('department')}</th><th className="gg-team-role-column">{t('memberRole')}</th>
      <th className="gg-team-agent-column">{t('agents')} <InfoTooltip label={t('agentStatusHint')} content={t('agentStatusHint')} /></th>
      {admin && <th className="gg-team-usage-column">{t('monthCredits')} <InfoTooltip label={t('usageColumnHint')} content={t('usageColumnHint')} /></th>}
      <th className="gg-team-recent-column">{t('memberRecent')}</th>
    </> : <><th className="gg-team-state-column">{t('memberStatus')}</th><th>{t(tab === 'pending' ? 'inviteTime' : 'handoff')}</th></>}
  </tr></thead>
}

function RosterInvitationRow({ colCount, dialogs }: { colCount: number; dialogs: RosterDialogState }) {
  const { t } = useTranslation('team'), { inviteEmail, setInviteEmail, startsInvitation } = dialogs
  return <tr className="gg-team-invite-row"><td colSpan={colCount}><form onSubmit={event => {
    event.preventDefault(); startsInvitation(inviteEmail)
  }}><span className="gg-team-mail-icon"><UserPlus size={16} /></span>
    <Field.Root><Field.Input type="email" required autoComplete="off" aria-label={t('memberEmail')}
      placeholder={t('inviteInline')} value={inviteEmail} onChange={event => setInviteEmail(event.target.value)} /></Field.Root>
    {inviteEmail.trim() && <Button size="sm" variant="ghost" type="submit">{t('inviteEnter')}</Button>}
  </form></td></tr>
}

const rosterEmptyLabel = { active: 'noMembers', pending: 'noInvites', disabled: 'noDisabledSeats' } as const

function RosterTableStatus({ view, filter, search, startsInvitation }: {
  view: RosterReads; filter: RosterFilter; search: string; startsInvitation: (email: string) => void
}) {
  const { t } = useTranslation('team'), { tab, admin, data, directory, rows } = view
  if (!data && directory.state === 'error') return <TeamReadingState reading={directory} />
  if (!data && directory.state === 'unknown') return <span className="sr-only" role="status">{t('loading')}</span>
  if (!data || rows.length) return null
  const filtered = tab === 'active' && (search || filter.unit_ids?.length || filter.include_unassigned || filter.roles?.length)
  const inviteHint = tab === 'active' && search && admin && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(search)
  return <div className="gg-team-roster-empty"><PaneEmptyState icon={<Users size={22} />}
    caption={filtered ? t('noResults') : t(rosterEmptyLabel[tab])}
    action={inviteHint && <Button variant="ghost" onClick={() => startsInvitation(search)}>{t('inviteAddress', { email: search })}</Button>} /></div>
}

function commandFor(row: RosterSeat, admin: boolean): TeamMember | null {
  return admin && row.email && row.state !== 'provisioning' ? {
    id: row.id, name: row.name, role: row.role, email: row.email, revision: row.revision, state: row.state,
    identity_id: 'identity_id' in row ? row.identity_id : null,
  } : null
}

function RosterName({ row, view }: { row: RosterSeat; view: RosterReads }) {
  const { t } = useTranslation('team'), { context, admin } = view
  if (!('identity_id' in row)) return <div className="gg-team-person"><span className="gg-team-mail-icon"><Mail size={16} /></span><strong title={row.email}>{row.email}</strong></div>
  return <div className="gg-team-person"><Avatar name={row.name} avatarUrl={'avatar' in row ? row.avatar : null} seed={row.identity_id ?? row.id} isAgent={false} size="sm" /><div>
    <strong title={row.name}>{row.name}{row.id === context.member_id && <small> {t('selfMarker')}</small>}</strong>
    <span title={admin ? row.email : undefined}>{admin ? row.email : row.gugu_number === null ? t('guguNumberUnassigned') : t('guguNumberValue', { number: row.gugu_number })}</span>
  </div></div>
}

function RosterBodyRow({ row, view, selection, dialogs, drawer, refreshRoster }: RosterRowActions & { row: RosterSeat }) {
  const { t } = useTranslation('team'), { admin, usageReading, canSelect, memberUsage } = view
  const { all, selected, select } = selection
  const active = row.state === 'active' ? row : null, showUsage = active !== null && admin
  const amount = showUsage ? memberUsage(active) : undefined
  const action = commandFor(row, admin)
  const line = <tr className="gg-team-member" data-person="" data-usage={showUsage} tabIndex={active ? 0 : undefined}
    onClick={event => {
      if (!active || (event.target as HTMLElement).closest('button,input,[role=menuitem]')) return
      drawer.show(event.currentTarget, row.id)
    }}
    onKeyDown={event => { if (active && event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault(); drawer.show(event.currentTarget, row.id)
    } }}>
    {active && admin && <td className="gg-team-select"><TeamCheckbox checked={all !== null || selected.has(row.id)}
      disabled={!canSelect} label={t('selectMember', { name: row.name })} onChange={checked => select([active], checked)} /></td>}
    <td><RosterName row={row} view={view} /></td>
    {row.state === 'active' ? <RosterActiveCells active={row} view={view} amount={amount} showUsage={showUsage} />
      : <RosterInactiveCells row={row} />}
  </tr>
  return action ? <TeamMemberMenu member={action} row={line}
    onCap={active && amount && usageReading.state === 'value' && !usageReading.error ? () => dialogs.setEditing([{ id: row.id, name: row.name }]) : undefined}
    onCommand={value => dialogs.setCommand({ member: action, action: value })} onChanged={refreshRoster} onError={dialogs.setError} /> : line
}

function RosterActiveCells({ active, view, amount, showUsage }: {
  active: ActiveSeat; view: RosterReads; amount: TeamMemberUsage | undefined; showUsage: boolean
}) {
  const { t, i18n } = useTranslation('team'), { nodes, usageReading, recentReading, recentLabel } = view
  const path = departmentPath(nodes, active.unit_id), fmt = new Intl.NumberFormat(i18n.resolvedLanguage)
  return <>
    <td className="gg-team-dept-column"><span className="gg-team-cell-ell" title={path.join(' › ') || undefined}>
      {path.at(-1) ?? (active.unit_id === null ? t('unassignedDepartment') : '—')}</span></td>
    <td className="gg-team-role-column"><span className="gg-team-role" data-role={active.role} title={teamRoleLabel(active.role, t)}>{teamRoleLabel(active.role, t)}</span></td>
    <td className="gg-team-agent-column"><div className="gg-team-agent-cell"><b>{fmt.format(active.agent_counts.agent_count)}</b>{active.agent_counts.agent_count ? <AgentStatusBar counts={active.agent_counts} /> : <small>{t('noAgentsYet')}</small>}</div></td>
    {showUsage && <td className="gg-team-usage-column">{amount ? <MemberUsage panel member={{ ...amount, name: active.name }} />
      : usageReading.state === 'unknown' ? <Unknown className="h-4 w-16" /> : '—'}</td>}
    <td className="gg-team-recent-column">
      {recentReading.state === 'unknown' || recentReading.state === 'error' ? <Unknown className="h-4 w-10" /> : recentLabel(active.id)}
    </td>
  </>
}

function RosterInactiveCells({ row }: { row: Exclude<RosterSeat, ActiveSeat> }) {
  const { t, i18n } = useTranslation('team')
  const time = new Intl.DateTimeFormat(i18n.resolvedLanguage, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
  return <>
    <td className="gg-team-state-column"><span className="gg-team-role">{t(row.state === 'provisioning' ? 'seatProvisioning' : row.state)}</span></td>
    <td>{row.state === 'disabled' ? (row.handoff.availability === 'unavailable' ? t('handoffUnavailable') :
      row.handoff.recipient_name ? t(row.handoff.state === 'complete' ? 'handoffCompleteTo' : 'handoffPendingTo', { name: row.handoff.recipient_name }) :
        t(row.handoff.state === 'complete' ? 'handoffComplete' : 'handoffPending')) :
      'invited_at' in row && row.invited_at ? t('invitedAt', { date: time.format(new Date(row.invited_at)) }) : '—'}</td>
  </>
}

function RosterDrawer({ view, drawer, dialogs }: { view: RosterReads; drawer: RosterDrawerState; dialogs: RosterDialogState }) {
  const { seat, close } = drawer, { admin, usageReading, memberUsage, data, tree, canSelect, context, nodes } = view
  if (!seat) return null
  const usage = admin && usageReading.state === 'value' && !usageReading.error ? memberUsage(seat) : undefined
  const assign = admin && tree && canSelect ? () => {
    if (!data || !tree) return
    dialogs.setMoving({ member_ids: [seat.id], currentUnit: seat.unit_id, name: seat.name, revision: data.organization_revision })
  } : undefined
  return <RosterMemberDrawer key={seat.id} member={seat} nodes={nodes} ownContext={context}
    usage={usage} cap={usage && { ...usage, name: seat.name }} close={close} refreshCaps={refreshTeam} assign={assign} />
}

function RosterDialogs({ view, dialogs, refreshRoster }: { view: RosterReads; dialogs: RosterDialogState; refreshRoster: () => Promise<void> }) {
  const { t } = useTranslation('team'), { admin, context, nodes, tree } = view
  const { command, editing, editingFiltered, moving, inviting, setError, setStatus } = dialogs
  if (!admin) return null
  return <>
    {inviting && <TeamInviteDialog initialEmail={inviting} onClose={() => dialogs.setInviting(null)}
      onSaved={async () => { dialogs.setInviteEmail(''); await refreshRoster() }} />}
    {command && <TeamMemberCommandDialog member={command.member} action={command.action}
      onClose={() => dialogs.setCommand(null)} onChanged={refreshRoster} />}
    {editing && <RosterCapDialog context={context} selected={editing} onClose={() => dialogs.setEditing(null)} onSaved={refreshTeam} />}
    {editingFiltered && <CapDialog filtered={editingFiltered} panel onClose={() => dialogs.setEditingFiltered(null)}
      onSaved={async () => { setStatus(t('capSaved')); await refreshTeam() }}
      onConflict={async () => { setError(t('selectionChanged')); await refreshTeam() }} />}
    {moving && tree && <MoveDepartmentDialog nodes={nodes} request={moving} context={context}
      onClose={() => dialogs.setMoving(null)} onSaved={async count => { setStatus(t('departmentChanged', { count })); await refreshRoster() }}
      onConflict={async () => { setError(t('selectionChanged')); await refreshTeam() }} />}
  </>
}

function RosterCapDialog({ context, selected, onClose, onSaved }: {
  context: CurrentTeamContext; selected: SelectedSeat[]; onClose: () => void; onSaved: () => Promise<void>
}) {
  const { t } = useTranslation('team')
  // Explicit selection only, one fresh read of every selected seat, never one request per row.
  const api = useTeamApi()
  const [reading, setReading] = useState<Reading<Awaited<ReturnType<typeof api.memberUsageBatch>>>>({ state: 'unknown' })
  const load = useCallback(async (signal?: AbortSignal) => {
    setReading({ state: 'unknown' })
    try {
      const value = await api.memberUsageBatch(selected.map(seat => seat.id).sort(), signal)
      if (value.team_id !== context.team_id) throw new TeamApiError('team_identity_required')
      if (!signal?.aborted) setReading({ state: 'value', value, error: null, stale: false })
    } catch (cause) {
      if (!signal?.aborted) setReading({ state: 'error', error: cause instanceof Error ? cause : new TeamApiError('dependency_unavailable'),
        retry: () => load() })
    }
  }, [api, selected, context.team_id])
  useEffect(() => { const abort = new AbortController(); void load(abort.signal); return () => abort.abort() }, [load])
  if (reading.state !== 'value') return <TeamDialog title={t('bulkCap')} onClose={onClose}><TeamReadingState reading={reading} /></TeamDialog>
  const names = new Map(selected.map(seat => [seat.id, seat.name]))
  return <CapDialog panel targets={reading.value.members.map(value => ({ ...value, name: names.get(value.member_id)! }))} onClose={onClose} onSaved={onSaved} />
}

function MoveDepartmentDialog({ nodes, request, context, onClose, onSaved, onConflict }: {
  nodes: Department[]; request: MoveRequest; context: CurrentTeamContext; onClose: () => void
  onSaved: (count: number) => Promise<void>; onConflict: () => Promise<void>
}) {
  const { t } = useTranslation('team'), [busy, setBusy] = useState(false), [error, setError] = useState(''), api = useTeamApi(), key = useTeamCommandKey()
  const count = 'member_ids' in request ? request.member_ids.length : request.expected_count
  async function assign(unit_id: string | null) {
    if (busy || request.currentUnit === unit_id) return
    const payload: Assignment = 'member_ids' in request ? { unit_id, member_ids: request.member_ids }
      : { unit_id, filter: request.filter, expected_count: request.expected_count }
    setBusy(true); setError('')
    try {
      const result = await api.assignMembers(payload, request.revision, key([request.revision, payload]))
      if (result.team_id !== context.team_id) throw new TeamApiError('team_identity_required')
      await onSaved(result.changed_count); onClose()
    } catch (cause) {
      if (cause instanceof TeamApiError && (cause.code === 'workspace_selection_changed' || cause.code === 'version_conflict')) {
        await onConflict(); onClose()
      } else setError(teamErrorCopy(cause, t))
    } finally { setBusy(false) }
  }
  return <TeamDialog title={t('assignDepartment')} onClose={() => { if (!busy) onClose() }} actions={<Button disabled={busy} onClick={onClose}>{t('cancel')}</Button>}>
    <p>{request.name ?? t('selectedCount', { count })}</p>
    {error && <p role="alert" className="gg-team-error">{error}</p>}
    <DepartmentChoices single disabled={busy} nodes={nodes}
      selection={request.currentUnit === undefined ? [] : [request.currentUnit ?? '']} onPick={id => { void assign(id || null) }} />
  </TeamDialog>
}

function useMemberActivityClock(activity: Record<string, string | null> | null | undefined): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!activity) return
    const dates = Object.values(activity)
    let timer: ReturnType<typeof setTimeout> | undefined
    const sync = () => {
      clearTimeout(timer)
      const instant = Date.now()
      setNow(instant)
      const delay = nextMemberActivityTick(dates, instant)
      if (delay !== false) timer = setTimeout(sync, delay)
    }
    sync()
    window.addEventListener('focus', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [activity])
  return now
}
