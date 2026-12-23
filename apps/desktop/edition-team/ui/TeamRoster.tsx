import { useCallback, useDeferredValue, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { useAuth } from '@gugu/edition-api/store/auth'
import { Avatar } from '@gugu/edition-api/components/Avatar'
import { Button } from '@gugu/edition-api/components/ui/Button'
import { PaneEmptyState } from '@gugu/edition-api/components/ui/PaneEmptyState'
import { RefreshFailed } from '@gugu/edition-api/components/ui/RefreshFailed'
import { SearchField } from '@gugu/edition-api/components/ui/SearchField'
import { SegmentedTabs } from '@gugu/edition-api/components/ui/SegmentedTabs'
import { Unknown } from '@gugu/edition-api/components/ui/Unknown'
import { InfoTooltip } from '@gugu/edition-api/components/ui/Popover'
import { Mail, UserPlus, Users } from '@gugu/edition-api/lib/icons'
import { refreshTag, UNKNOWN, useReplica, useReplicaFetching, valueOf } from '@gugu/edition-api/lib/replica'
import { useTeamSession } from './context'
import { CAP_LIMIT, MemberAgentCount, MemberUsage, RosterMemberDrawer, RosterPager, useSeatProgress } from './TeamRosterParts'
import { TeamPhoneRosterRow, TeamPhoneSeatCells, TeamPhoneSelectionBar } from './TeamPhoneRoster'
import { RosterFilterControl } from './TeamRosterFilters'
import { TeamCheckbox, TeamDialog, TeamReadFailed, TeamReadingState } from './TeamPrimitives'
import { CapDialog } from './TeamCredits'
import { TeamInviteDialog } from './TeamInviteDialog'
import { TeamMemberCommandDialog, TeamMemberMenu, type TeamMemberCommand } from './TeamMembers'
import { TEAM, teamCapSelectionUsage, teamDepartments, teamRosterPage, teamSeatUsage } from './replicas'
import { teamRoleLabel } from './copy'
import { commandMember, seatTarget, useSeat } from './seatLookup'
import type { CurrentTeamContext, TeamMember, TeamMemberUsage } from '../domain/types'
import type { ActiveSeat, RosterFilter, RosterPage, RosterSeat, RosterTab } from '../domain/organization'
import { BulkDepartmentPicker, MemberDepartmentSummary, type DepartmentEditing } from './TeamDepartmentMembership'

export type DrawerChange = (close: (() => void) | null) => void
const TABS = ['active', 'pending', 'disabled'] as const
type SelectedSeat = { id: string; name: string; unit_ids: string[] }
type AllFiltered = { filter: RosterFilter; expected_count: number }

export function TeamRoster(props: { phone?: boolean; onDrawerChange?: DrawerChange; initialMember?: ActiveSeat; initialFilter?: RosterFilter }) {
  const { user } = useAuth(), session = useTeamSession()
  if (session.status !== 'ready' || !session.context) return null
  return <RosterContent key={`${user?.id}:${session.context.team_id}:${session.context.role}`} context={session.context} {...props} />
}

function RosterContent({ context, phone = false, onDrawerChange, initialMember, initialFilter = {} }: { context: CurrentTeamContext; phone?: boolean; onDrawerChange?: DrawerChange; initialMember?: ActiveSeat; initialFilter?: RosterFilter }) {
  const [query, setQuery] = useState(''), search = useDeferredValue(query.trim().normalize())
  const [filter, setFilter] = useState<RosterFilter>(initialFilter), [tab, setTab] = useState<RosterTab>('active')
  const [pageState, setPageState] = useState({ page: 1, search: '' }), page = pageState.search === search ? pageState.page : 1
  const view = useRosterReads(context, phone, tab, filter, query, search, page)
  const selection = useRosterSelection(view)
  const dialogs = useRosterDialogs()
  const drawer = useRosterDrawer(context, view.activeRows, initialMember, onDrawerChange)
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
      changeSearch={next => { setQuery(next); resetList() }} changeFilter={next => { setFilter(next); resetList() }} opensInvitation={dialogs.opensInvitation} />
    {!phone && <RosterBulkBar view={view} selection={selection} dialogs={dialogs} />}
    <RosterFeedback view={view} selection={selection} dialogs={dialogs} />
    <RosterTable view={view} selection={selection} dialogs={dialogs} drawer={drawer} filter={filter} search={search}
      scroll={scroll} refreshRoster={refreshRoster} />
    <RosterPager page={page} size={size} total={data?.total_count} onPage={choosePage} compact={phone} unit="people" />
    {phone && <TeamPhoneSelectionBar view={view} selection={selection} dialogs={dialogs} />}
    <RosterDrawer view={view} dialogs={dialogs} drawer={drawer} refreshRoster={refreshRoster} />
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
  const seats = useRosterSeatReads(context, admin, stable, activeRows)
  const editing: DepartmentEditing | undefined = admin && tree ? { context, phone, revision: tree.organization_revision, settings: tree.settings } : undefined
  return { context, phone, editing, admin, tab, size, liveFilter, directory, departments, data, tree, currentCounts, rows, nodes, activeRows, canSelect, ...seats }
}
type RosterReads = ReturnType<typeof useRosterReads>

function useRosterSeatReads(context: CurrentTeamContext, admin: boolean, stable: boolean, activeRows: ActiveSeat[]) {
  const teamArgs = [context.team_id, context.membership_revision] as const
  const ids = activeRows.map(row => row.id).sort()
  const usageReading = useReplica(teamSeatUsage, admin && stable && ids.length ? [...teamArgs, context.role, ids] : null)
  const usage = valueOf(usageReading)?.members
  return { usageReading, memberUsage: (row: ActiveSeat) => usage?.find(value => value.member_id === row.id) }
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
      for (const member of members) { if (checked) next.set(member.id, { id: member.id, name: member.name, unit_ids: member.unit_ids }); else next.delete(member.id) }
      return next
    })
  }
  return { selected, all, setAll, allCurrent, hasUpdates, pageSelected, selectCount, clear, select }
}
type RosterSelection = ReturnType<typeof useRosterSelection>

function useRosterDialogs() {
  const [editingFiltered, setEditingFiltered] = useState<AllFiltered | null>(null)
  const [editing, setEditing] = useState<SelectedSeat[] | null>(null)
  const [command, setCommand] = useState<{ member: TeamMember; action: TeamMemberCommand } | null>(null)
  const [inviteEmail, setInviteEmail] = useState(''), [inviting, setInviting] = useState<string | null>(null)
  const [error, setError] = useState(''), [status, setStatus] = useState('')
  const startsInvitation = (email: string) => {
    setError('')
    if (email.trim()) setInviting(email.trim())
  }
  /** The empty invitation dialog, where the address is typed. */
  const opensInvitation = () => { setError(''); setInviting('') }
  return { editingFiltered, setEditingFiltered, editing, setEditing, command, setCommand,
    inviteEmail, setInviteEmail, inviting, setInviting, error, setError, status, setStatus, startsInvitation, opensInvitation }
}
type RosterDialogState = ReturnType<typeof useRosterDialogs>

function useRosterDrawer(context: CurrentTeamContext, activeRows: ActiveSeat[], initial: ActiveSeat | undefined, onDrawerChange?: DrawerChange) {
  const [member, setMember] = useState<string | null>(initial?.id ?? null)
  const focusRow = useRef<HTMLTableRowElement | null>(null)
  // Someone opened from another page may not be on this one: read that person, so their drawer still follows every change.
  const listed = activeRows.find(row => row.id === member)
  const lookup = useSeat(context, initial && member === initial.id && !listed ? seatTarget(initial) : null)
  const seat = listed ?? lookup.seat, open = Boolean(seat)
  const close = useCallback(() => { setMember(null); focusRow.current?.focus() }, [])
  useLayoutEffect(() => {
    if (!open) return
    onDrawerChange?.(close)
    return () => onDrawerChange?.(null)
  }, [open, close, onDrawerChange])
  return { seat, close, setMember, show: (row: HTMLTableRowElement, id: string) => { focusRow.current = row; setMember(id) } }
}
type RosterDrawerState = ReturnType<typeof useRosterDrawer>

function RosterToolbar({ view, query, filter, changeTab, changeSearch, changeFilter, opensInvitation }: {
  view: RosterReads; query: string; filter: RosterFilter; changeTab: (next: RosterTab) => void
  changeSearch: (next: string) => void; changeFilter: (next: RosterFilter) => void; opensInvitation: () => void
}) {
  const { t, i18n } = useTranslation('team')
  const { admin, tab, currentCounts, nodes, phone, tree } = view
  const fmt = new Intl.NumberFormat(i18n.resolvedLanguage)
  return <div className="gg-team-toolbar gg-team-roster-toolbar" data-no-tabs={!admin}>
    {admin && <SegmentedTabs value={tab} onChange={changeTab} ariaLabel={t('memberList')}
      items={TABS.map(value => ({ value, label: `${t(value === 'pending' ? 'invited' : value)} ${currentCounts?.[value] === undefined ? '…' : fmt.format(currentCounts[value]!)}` }))} />}
    {tab === 'active' && <div className="gg-team-roster-filters" data-invite={admin || undefined}>
      <SearchField maxLength={254} placeholder={t(admin ? 'searchNameNumberOrEmail' : 'searchNameOrNumber')} value={query} onChange={event => changeSearch(event.target.value)} />
      <RosterFilterControl kind="department" filter={filter} nodes={nodes} onChange={changeFilter} phone={phone} disabled={!tree} />
      <RosterFilterControl kind="role" filter={filter} onChange={changeFilter} phone={phone} />
      {admin && <Button size="sm" className="gg-team-roster-invite" onClick={opensInvitation}><UserPlus size={15} aria-hidden="true" /><span className={phone ? 'sr-only' : undefined}>{t('addMember')}</span></Button>}
    </div>}
  </div>
}

export type RosterSurfaceProps = { view: RosterReads; selection: RosterSelection; dialogs: RosterDialogState }

function filteredSelectionOffer({ canSelect, data, liveFilter }: RosterReads, { all, selected }: RosterSelection): AllFiltered | undefined {
  if (!canSelect || all || !data || data.total_count <= selected.size) return
  return { filter: liveFilter, expected_count: data.total_count }
}

function RosterBulkBar({ view, selection, dialogs }: RosterSurfaceProps) {
  const { t, i18n } = useTranslation('team')
  const { admin, tab, canSelect, editing, tree } = view
  const { selected, all, setAll, allCurrent, selectCount, clear } = selection
  if (!admin || tab !== 'active' || selectCount === 0) return null
  const withinLimit = all ? allCurrent : selectCount <= CAP_LIMIT
  const offer = filteredSelectionOffer(view, selection)
  const fmt = new Intl.NumberFormat(i18n.resolvedLanguage)
  return <div className="gg-team-bulk" role="group" aria-label={t('memberActions')}>
    <strong>{t('selectedCount', { count: selectCount })}</strong>
    {offer && <Button size="sm" variant="ghost" onClick={() => {
      setAll(offer); dialogs.setError('')
    }}>{t('selectFiltered', { number: fmt.format(offer.expected_count) })}</Button>}
    {canSelect && withinLimit && <Button size="sm" variant="ghost" onClick={() => {
      if (all) dialogs.setEditingFiltered(all); else dialogs.setEditing([...selected.values()])
    }} aria-label={t('setCap')}>{t('setCapShort')}</Button>}
    {!all && selectCount > CAP_LIMIT && <span>{t('bulkTooMany')}</span>}
    {withinLimit && editing && tree && canSelect && <BulkDepartmentPicker tree={tree} count={selectCount} several={[...selected.values()].filter(seat => seat.unit_ids.length > 1).length} editing={editing} onMoved={clear}
      target={all ?? { member_ids: [...selected.keys()].sort() }} />}
    <Button size="sm" variant="ghost" className="gg-team-clear-selection" onClick={clear}>{t('clearSelection')}</Button>
  </div>
}

function RosterFeedback({ view, selection, dialogs }: RosterSurfaceProps) {
  const { t } = useTranslation('team')
  const { departments, directory, admin, tab, usageReading } = view
  const { error, status } = dialogs
  return <>
    {(error || selection.hasUpdates) && <p role="alert" className="gg-team-error">{error || t('selectionChanged')}</p>}
    {status && <p role="status" className="gg-team-status">{status}</p>}
    <TeamReadFailed reading={departments} />{directory.state === 'value' && <RefreshFailed reading={directory} />}
    {admin && tab === 'active' && <TeamReadFailed reading={usageReading} />}
  </>
}

export type RosterRowActions = RosterSurfaceProps & { drawer: RosterDrawerState; refreshRoster: () => Promise<void> }

function RosterTable({ view, selection, dialogs, drawer, filter, search, scroll, refreshRoster }: RosterRowActions & {
  filter: RosterFilter; search: string; scroll: RefObject<HTMLDivElement | null>
}) {
  const { tab, admin, data, directory, rows, phone } = view
  const colCount = tab === 'active' ? admin ? 6 : 4 : 3
  return <div className="gg-team-table-scroll" ref={scroll}>
    <table className="gg-team-table" data-tab={tab}>
      {!phone && <RosterHeader view={view} selection={selection} />}
      <tbody aria-busy={!data && directory.state === 'unknown'}>
        {tab === 'pending' && admin && <RosterInvitationRow colCount={colCount} dialogs={dialogs} />}
        {!data && directory.state === 'unknown' && Array.from({ length: 6 }, (_, index) => <tr key={index} aria-hidden="true">
          {Array.from({ length: colCount }, (_, column) => <td key={column}><Unknown className="h-4 w-12 max-w-full" /></td>)}
        </tr>)}
        {rows.map(row => phone && row.state === 'active'
          ? <TeamPhoneRosterRow key={row.id} row={row} view={view} selection={selection} dialogs={dialogs} drawer={drawer} refreshRoster={refreshRoster} />
          : <RosterBodyRow key={row.id} row={row} view={view} selection={selection} dialogs={dialogs} drawer={drawer} refreshRoster={refreshRoster} />)}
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
    </> : <><th className="gg-team-state-column">{t('memberStatus')}</th><th>{t(tab === 'pending' ? 'inviteTime' : 'handoff')}</th></>}
  </tr></thead>
}

function RosterInvitationRow({ colCount, dialogs }: { colCount: number; dialogs: RosterDialogState }) {
  const { t } = useTranslation('team'), { inviteEmail, setInviteEmail, startsInvitation } = dialogs
  return <tr className="gg-team-invite-row"><td colSpan={colCount}><form onSubmit={event => {
    event.preventDefault(); startsInvitation(inviteEmail)
  }}><SearchField type="email" required autoComplete="off" aria-label={t('memberEmail')} icon={<UserPlus aria-hidden="true" className="size-[15px] shrink-0" />}
      placeholder={t('inviteInline')} value={inviteEmail} onChange={event => setInviteEmail(event.target.value)} />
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

function RosterName({ row, view }: { row: RosterSeat; view: RosterReads }) {
  const { t } = useTranslation('team'), { context, admin } = view
  if (!('identity_id' in row)) return <div className="gg-team-person"><span className="gg-team-mail-icon"><Mail size={16} /></span><strong title={row.email}>{row.email}</strong></div>
  return <div className="gg-team-person"><Avatar name={row.name} avatarUrl={'avatar' in row ? row.avatar : null} seed={row.identity_id ?? row.id} isAgent={false} size="sm" /><div>
    <strong title={row.name}>{row.name}{row.id === context.member_id && <small> {t('selfMarker')}</small>}</strong>
    <span title={admin ? row.email : undefined}>{admin ? row.email : row.gugu_number === null ? t('guguNumberUnassigned') : t('guguNumberValue', { number: row.gugu_number })}</span>
  </div></div>
}

function RosterBodyRow({ row, view, selection, dialogs, drawer, refreshRoster }: RosterRowActions & { row: RosterSeat }) {
  const { t } = useTranslation('team'), { admin, usageReading, canSelect, memberUsage, phone } = view
  const { all, selected, select } = selection
  const active = row.state === 'active' ? row : null, showUsage = active !== null && admin
  const amount = showUsage ? memberUsage(active) : undefined
  const action = commandMember(row, admin)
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
    {row.state !== 'active' && phone ? <TeamPhoneSeatCells row={row} /> : <td><RosterName row={row} view={view} /></td>}
    {row.state === 'active' ? <RosterActiveCells active={row} view={view} amount={amount} showUsage={showUsage} />
      : !phone && <RosterInactiveCells row={row} />}
  </tr>
  return action ? <TeamMemberMenu member={action} row={line}
    onCap={active && amount && usageReading.state === 'value' && !usageReading.error ? () => dialogs.setEditing([{ id: row.id, name: row.name, unit_ids: active.unit_ids }]) : undefined}
    onCommand={value => dialogs.setCommand({ member: action, action: value })} onChanged={refreshRoster} onError={dialogs.setError} /> : line
}

function RosterActiveCells({ active, view, amount, showUsage }: {
  active: ActiveSeat; view: RosterReads; amount: TeamMemberUsage | undefined; showUsage: boolean
}) {
  const { t } = useTranslation('team'), { nodes, usageReading } = view
  return <>
    <td className="gg-team-dept-column"><MemberDepartmentSummary member={active} nodes={nodes} /></td>
    <td className="gg-team-role-column"><span className={active.role === 'member' ? 'gg-team-role-plain' : 'gg-team-role'} data-role={active.role} title={teamRoleLabel(active.role, t)}>{teamRoleLabel(active.role, t)}</span></td>
    <td className="gg-team-agent-column"><MemberAgentCount agents={active.agents} /></td>
    {showUsage && <td className="gg-team-usage-column">{amount ? <MemberUsage panel member={{ ...amount, name: active.name }} />
      : usageReading.state === 'unknown' ? <Unknown className="h-4 w-16" /> : '—'}</td>}
  </>
}

function RosterInactiveCells({ row }: { row: Exclude<RosterSeat, ActiveSeat> }) {
  const { state, detail } = useSeatProgress()(row)
  return <>
    <td className="gg-team-state-column"><span className="gg-team-role">{state}</span></td>
    <td>{detail ?? '—'}</td>
  </>
}

function RosterDrawer({ view, dialogs, drawer, refreshRoster }: Omit<RosterRowActions, 'selection'>) {
  const { seat, close } = drawer, { admin, usageReading, memberUsage, context, nodes, editing, phone } = view
  if (!seat) return null
  // Holding a row picks people on the phone, so what the row's menu does is here instead.
  const member = phone ? commandMember(seat, admin) : null
  const usage = admin && usageReading.state === 'value' && !usageReading.error ? memberUsage(seat) : undefined
  return <RosterMemberDrawer key={seat.id} member={seat} nodes={nodes} ownContext={context}
    usage={usage} cap={usage && { ...usage, name: seat.name }} close={close} refreshCaps={refreshTeam} editing={editing}
    actions={member && <TeamMemberMenu member={member} onCommand={action => dialogs.setCommand({ member, action })} onChanged={refreshRoster} onError={dialogs.setError} />} />
}

function RosterDialogs({ view, dialogs, refreshRoster }: { view: RosterReads; dialogs: RosterDialogState; refreshRoster: () => Promise<void> }) {
  const { t } = useTranslation('team'), { admin, context } = view
  const { command, editing, editingFiltered, inviting, setError, setStatus } = dialogs
  if (!admin) return null
  return <>
    {inviting !== null && <TeamInviteDialog initialEmail={inviting || undefined} onClose={() => dialogs.setInviting(null)}
      onSaved={async () => { dialogs.setInviteEmail(''); await refreshRoster() }} />}
    {command && <TeamMemberCommandDialog member={command.member} action={command.action}
      onClose={() => dialogs.setCommand(null)} onChanged={refreshRoster} />}
    {editing && <RosterCapDialog context={context} selected={editing} onClose={() => dialogs.setEditing(null)} onSaved={refreshTeam} />}
    {editingFiltered && <CapDialog filtered={editingFiltered} panel onClose={() => dialogs.setEditingFiltered(null)}
      onSaved={async () => { setStatus(t('capSaved')); await refreshTeam() }}
      onConflict={async () => { setError(t('selectionChanged')); await refreshTeam() }} />}
  </>
}

function RosterCapDialog({ context, selected, onClose, onSaved }: {
  context: CurrentTeamContext; selected: SelectedSeat[]; onClose: () => void; onSaved: () => Promise<void>
}) {
  const { t } = useTranslation('team')
  // Don't reuse a prior opening's snapshot, even when the administrator selects the same seats again.
  const opening = useId()
  const args: [string, number, string, string[]] = [context.team_id, context.membership_revision, opening, selected.map(seat => seat.id).sort()]
  const reading = useReplica(teamCapSelectionUsage, args)
  const fetching = useReplicaFetching(teamCapSelectionUsage, args)
  if (reading.state !== 'value') return <TeamDialog title={t('bulkCap')} onClose={onClose}>
    <TeamReadingState reading={fetching ? UNKNOWN : reading} />
  </TeamDialog>
  const names = new Map(selected.map(seat => [seat.id, seat.name]))
  return <CapDialog panel targets={reading.value.members.map(value => ({ ...value, name: names.get(value.member_id)! }))} onClose={onClose} onSaved={onSaved} />
}
