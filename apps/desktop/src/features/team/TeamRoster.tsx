import { formatCalendarDate } from '@gugu/session-shared/format'
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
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
import type { CurrentTeamContext, TeamMember } from './types'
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
  const { t, i18n } = useTranslation('team'), admin = context.role !== 'member'
  const fmt = new Intl.NumberFormat(i18n.resolvedLanguage)
  const [query, setQuery] = useState(''), search = useDeferredValue(query.trim().normalize())
  const [filter, setFilter] = useState<RosterFilter>({}), [tab, setTab] = useState<RosterTab>('active')
  const [pageState, setPageState] = useState({ page: 1, search: '' }), page = pageState.search === search ? pageState.page : 1
  const [selected, setSelected] = useState<Map<string, SelectedSeat>>(() => new Map())
  const [all, setAll] = useState<AllFiltered | null>(null)
  const [editingFiltered, setEditingFiltered] = useState<AllFiltered | null>(null)
  const [editing, setEditing] = useState<SelectedSeat[] | null>(null), [moving, setMoving] = useState<MoveRequest | null>(null)
  const [drawer, setDrawer] = useState<string | null>(null), [command, setCommand] = useState<{ member: TeamMember; action: TeamMemberCommand } | null>(null)
  const [inviteEmail, setInviteEmail] = useState(''), [inviting, setInviting] = useState<string | null>(null)
  const [error, setError] = useState(''), [status, setStatus] = useState('')
  const size = phone ? 8 : 10, teamArgs = [context.team_id, context.membership_revision] as const
  const liveFilter: RosterFilter = tab === 'active' ? {
    ...(filter.unit_ids?.length ? { unit_ids: filter.unit_ids } : {}),
    ...(filter.include_unassigned ? { include_unassigned: true } : {}),
    ...(filter.roles?.length ? { roles: filter.roles } : {}),
    ...(search ? { query: search } : {}),
  } : {}
  const directory = useReplica(teamRosterPage, [...teamArgs, { tab, filter: liveFilter, page, pageSize: size, viewer: context.role }])
  const departments = useReplica(teamDepartments, [...teamArgs])
  const data = valueOf(directory), tree = valueOf(departments)
  const [tabCounts, setTabCounts] = useState<RosterPage['tab_counts']>()
  const currentCounts = data?.tab_counts ?? tabCounts
  useEffect(() => { if (data) setTabCounts(data.tab_counts) }, [data])
  const rows = data?.rows ?? [], nodes = tree?.nodes ?? []
  const stable = query.trim().normalize() === search
  const activeRows = rows.filter((row): row is ActiveSeat => row.state === 'active')
  const drawerSeat = activeRows.find(row => row.id === drawer)
  const canSelect = admin && stable && tab === 'active' && directory.state === 'value' && !directory.error
  const usageReading = useReplica(teamSeatUsage, admin && stable && activeRows.length ? [...teamArgs, context.role, activeRows.map(row => row.id).sort()] : null)
  const usage = valueOf(usageReading)?.members
  const recentReading = useReplica(teamSeatForegroundActivity, stable && tab === 'active' && activeRows.length
    ? [...teamArgs, activeRows.map(row => row.id).sort()] : null)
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
  const allCurrent = all !== null && all.expected_count === data?.total_count
  const hasUpdates = all !== null && data !== undefined && !allCurrent
  const pageSelected = activeRows.length > 0 && (all !== null || activeRows.every(member => selected.has(member.id)))
  const selectCount = all?.expected_count ?? selected.size
  const focusRow = useRef<HTMLTableRowElement | null>(null), scroll = useRef<HTMLDivElement | null>(null)
  const closeDrawer = useCallback(() => { setDrawer(null); focusRow.current?.focus() }, [])
  const drawerOpen = Boolean(drawerSeat)
  useLayoutEffect(() => {
    if (!drawerOpen) return
    onDrawerChange?.(closeDrawer)
    return () => onDrawerChange?.(null)
  }, [drawerOpen, closeDrawer, onDrawerChange])
  const choosePage = (next: number) => {
    setPageState({ page: next, search })
    setDrawer(null)
    if (scroll.current) scroll.current.scrollTop = 0
  }
  useEffect(() => {
    if (!data || data.total_count > (page - 1) * size || page <= 1) return
    setPageState({ page: Math.max(1, Math.ceil(data.total_count / size)), search })
  }, [data, page, size, search])
  const clear = () => { setSelected(new Map()); setAll(null) }
  const changeFilter = (next: RosterFilter) => { setFilter(next); choosePage(1); clear(); setError(''); setStatus('') }
  const changeTab = (next: RosterTab) => { setTab(next); choosePage(1); clear(); setError(''); setStatus('') }
  const changeSearch = (next: string) => { setQuery(next); choosePage(1); clear(); setError(''); setStatus('') }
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
  const refresh = () => refreshTag(TEAM)
  const refreshRoster = async () => { await refresh(); clear() }
  const moveExplicit = (row: ActiveSeat) => {
    if (!data || !tree) return
    setMoving({ member_ids: [row.id], currentUnit: row.unit_id, name: row.name, revision: data.organization_revision })
  }
  const startsInvitation = (email: string) => {
    setError('')
    if (email.trim()) setInviting(email.trim())
  }
  const commandFor = (row: RosterSeat): TeamMember | null => admin && row.email && row.state !== 'provisioning' ? {
    id: row.id, name: row.name, role: row.role, email: row.email, revision: row.revision, state: row.state,
    identity_id: 'identity_id' in row ? row.identity_id : null,
  } : null

  const nameCells = (row: RosterSeat) => {
    if (!('identity_id' in row)) return <div className="gg-team-person"><span className="gg-team-mail-icon"><Mail size={16} /></span><strong title={row.email}>{row.email}</strong></div>
    return <div className="gg-team-person"><Avatar name={row.name} avatarUrl={'avatar' in row ? row.avatar : null} seed={row.identity_id ?? row.id} isAgent={false} size="sm" /><div>
      <strong title={row.name}>{row.name}{row.id === context.member_id && <small> {t('selfMarker')}</small>}</strong>
      <span title={admin ? row.email : undefined}>{admin ? row.email : row.gugu_number === null ? t('guguNumberUnassigned') : t('guguNumberValue', { number: row.gugu_number })}</span>
    </div></div>
  }
  const time = new Intl.DateTimeFormat(i18n.resolvedLanguage, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
  const inviteHint = tab === 'active' && search && admin && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(search)
  const colCount = tab === 'active' ? admin ? 7 : 5 : 3
  const memberUsage = (row: ActiveSeat) => usage?.find(value => value.member_id === row.id)
  const bodyRow = (row: RosterSeat) => {
    const active = row.state === 'active' ? row : null, showUsage = active !== null && admin
    const amount = showUsage ? memberUsage(active) : undefined
    const path = active ? departmentPath(nodes, active.unit_id) : []
    const action = commandFor(row)
    const line: ReactElement = <tr key={row.id} className="gg-team-member" data-person="" data-usage={showUsage} tabIndex={active ? 0 : undefined}
      onClick={event => {
        if (!active || (event.target as HTMLElement).closest('button,input,[role=menuitem]')) return
        focusRow.current = event.currentTarget; setDrawer(row.id)
      }}
      onKeyDown={event => { if (active && event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault(); focusRow.current = event.currentTarget; setDrawer(row.id)
      } }}>
      {active && admin && <td className="gg-team-select"><TeamCheckbox checked={all !== null || selected.has(row.id)}
        disabled={!canSelect} label={t('selectMember', { name: row.name })} onChange={checked => select([active], checked)} /></td>}
      <td>{nameCells(row)}</td>
      {active ? <>
        <td className="gg-team-dept-column"><span className="gg-team-cell-ell" title={path.join(' › ') || undefined}>
          {path.at(-1) ?? (active.unit_id === null ? t('unassignedDepartment') : '—')}</span></td>
        <td className="gg-team-role-column"><span className="gg-team-role" data-role={row.role} title={teamRoleLabel(row.role, t)}>{teamRoleLabel(row.role, t)}</span></td>
        <td className="gg-team-agent-column"><div className="gg-team-agent-cell"><b>{fmt.format(active.agent_counts.agent_count)}</b>{active.agent_counts.agent_count ? <AgentStatusBar counts={active.agent_counts} /> : <small>{t('noAgentsYet')}</small>}</div></td>
        {showUsage && <td className="gg-team-usage-column">{amount ? <MemberUsage panel member={{ ...amount, name: row.name }} />
          : usageReading.state === 'unknown' ? <Unknown className="h-4 w-16" /> : '—'}</td>}
        <td className="gg-team-recent-column">
          {recentReading.state === 'unknown' || recentReading.state === 'error' ? <Unknown className="h-4 w-10" /> : recentLabel(row.id)}
        </td>
      </> : <>
        <td className="gg-team-state-column"><span className="gg-team-role">{t(row.state === 'provisioning' ? 'seatProvisioning' : row.state)}</span></td>
        <td>{row.state === 'disabled' ? (row.handoff.availability === 'unavailable' ? t('handoffUnavailable') :
          row.handoff.recipient_name ? t(row.handoff.state === 'complete' ? 'handoffCompleteTo' : 'handoffPendingTo', { name: row.handoff.recipient_name }) :
            t(row.handoff.state === 'complete' ? 'handoffComplete' : 'handoffPending')) :
          'invited_at' in row && row.invited_at ? t('invitedAt', { date: time.format(new Date(row.invited_at)) }) : '—'}</td>
      </>}
    </tr>
    return action ? <TeamMemberMenu key={row.id} member={action} row={line}
      onCap={active && amount && usageReading.state === 'value' && !usageReading.error ? () => setEditing([{ id: row.id, name: row.name }]) : undefined}
      onCommand={value => setCommand({ member: action, action: value })} onChanged={refreshRoster} onError={setError} /> : line
  }

  const drawerUsage = drawerSeat && admin && usageReading.state === 'value' && !usageReading.error ? memberUsage(drawerSeat) : undefined
  return <div className="gg-team-page gg-team-roster" data-testid="team-page" data-section="members" data-phone={phone || undefined}>
    <div className="gg-team-toolbar gg-team-roster-toolbar" data-no-tabs={!admin}>
      {admin && <SegmentedTabs value={tab} onChange={changeTab} ariaLabel={t('memberList')}
        items={TABS.map(value => ({ value, label: `${t(value === 'pending' ? 'invited' : value)} ${currentCounts?.[value] === undefined ? '…' : fmt.format(currentCounts[value]!)}` }))} />}
      {tab === 'active' && <div className="gg-team-roster-filters">
        <SearchField maxLength={254} placeholder={t(admin ? 'searchNameNumberOrEmail' : 'searchNameOrNumber')} value={query} onChange={event => changeSearch(event.target.value)} />
        <RosterFilterControl kind="department" filter={filter} nodes={nodes} onChange={changeFilter} phone={phone} disabled={!tree} />
        <RosterFilterControl kind="role" filter={filter} onChange={changeFilter} phone={phone} />
      </div>}
    </div>
    {admin && tab === 'active' && selectCount > 0 && <div className="gg-team-bulk" role="group" aria-label={t('memberActions')}>
      {phone && <TeamCheckbox checked={pageSelected} indeterminate={!pageSelected} onChange={checked => select(activeRows, checked)}
        disabled={!canSelect || activeRows.length === 0} label={t('selectPage')} />}
      <strong>{t('selectedCount', { count: selectCount })}</strong>
      {canSelect && !all && pageSelected && data && data.total_count > selected.size && <Button size="sm" variant="ghost" onClick={() => {
        setAll({ filter: liveFilter, expected_count: data.total_count }); setError('')
      }}>{t('selectFiltered', { number: fmt.format(data.total_count) })}</Button>}
      {canSelect && (all ? allCurrent : selectCount <= capLimit) && <Button size="sm" variant="ghost" onClick={() => {
        if (all) setEditingFiltered(all); else setEditing([...selected.values()])
      }} aria-label={t('setCap')}>{t('setCapShort')}</Button>}
      {!all && selectCount > capLimit && <span>{t('bulkTooMany')}</span>}
      {(all ? allCurrent : selectCount <= capLimit) && data && tree && canSelect && <Button size="sm" variant="ghost" onClick={() => setMoving({
        ...(all ?? { member_ids: [...selected.keys()].sort() }), revision: data.organization_revision,
      })}>{t('assignDepartment')}</Button>}
      <Button size="sm" variant="ghost" className="gg-team-clear-selection" onClick={clear}>{t('clearSelection')}</Button>
    </div>}
    {(error || hasUpdates) && <p role="alert" className="gg-team-error">{error || t('selectionChanged')}</p>}
    {status && <p role="status" className="gg-team-status">{status}</p>}
    <RefreshFailed reading={departments} />{directory.state === 'value' && <RefreshFailed reading={directory} />}
    {admin && tab === 'active' && <RefreshFailed reading={usageReading} />}
    {tab === 'active' && <RefreshFailed reading={recentReading} />}
    <div className="gg-team-table-scroll" ref={scroll}>
      <table className="gg-team-table" data-tab={tab}><thead><tr>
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
        <tbody aria-busy={!data && directory.state === 'unknown'}>
          {tab === 'pending' && admin && <tr className="gg-team-invite-row"><td colSpan={colCount}><form onSubmit={event => {
            event.preventDefault(); startsInvitation(inviteEmail)
          }}><span className="gg-team-mail-icon"><UserPlus size={16} /></span>
            <Field.Root><Field.Input type="email" required autoComplete="off" aria-label={t('memberEmail')}
              placeholder={t('inviteInline')} value={inviteEmail} onChange={event => setInviteEmail(event.target.value)} /></Field.Root>
            {inviteEmail.trim() && <Button size="sm" variant="ghost" type="submit">{t('inviteEnter')}</Button>}
          </form></td></tr>}
          {!data && directory.state === 'unknown' && Array.from({ length: 6 }, (_, index) => <tr key={index} aria-hidden="true">
            {Array.from({ length: colCount }, (_, column) => <td key={column}><Unknown className="h-4 w-12 max-w-full" /></td>)}
          </tr>)}
          {rows.map(bodyRow)}
        </tbody>
      </table>
      {!data && directory.state === 'error' && <TeamReadingState reading={directory} />}
      {!data && directory.state === 'unknown' && <span className="sr-only" role="status">{t('loading')}</span>}
      {data && !rows.length && <div className="gg-team-roster-empty"><PaneEmptyState icon={<Users size={22} />}
        caption={tab === 'active' && (search || filter.unit_ids?.length || filter.include_unassigned || filter.roles?.length) ? t('noResults') : t(tab === 'pending' ? 'noInvites' : tab === 'disabled' ? 'noDisabledSeats' : 'noMembers')}
        action={inviteHint && <Button variant="ghost" onClick={() => startsInvitation(search)}>{t('inviteAddress', { email: search })}</Button>} /></div>}
    </div>
    <RosterPager page={page} size={size} total={data?.total_count} onPage={choosePage} />
    {drawerSeat && <RosterMemberDrawer key={drawerSeat.id} member={drawerSeat} nodes={nodes} ownContext={context}
      usage={drawerUsage} cap={drawerUsage && { ...drawerUsage, name: drawerSeat.name }} close={closeDrawer} refreshCaps={refresh}
      assign={admin && tree && canSelect ? () => moveExplicit(drawerSeat) : undefined} />}
    {admin && inviting && <TeamInviteDialog initialEmail={inviting} onClose={() => setInviting(null)}
      onSaved={async () => { setInviteEmail(''); await refreshRoster() }} />}
    {admin && command && <TeamMemberCommandDialog member={command.member} action={command.action}
      onClose={() => setCommand(null)} onChanged={refreshRoster} />}
    {admin && editing && <RosterCapDialog context={context} selected={editing} onClose={() => setEditing(null)} onSaved={refresh} />}
    {admin && editingFiltered && <CapDialog filtered={editingFiltered} panel onClose={() => setEditingFiltered(null)}
      onSaved={async () => { setStatus(t('capSaved')); await refresh() }}
      onConflict={async () => { setError(t('selectionChanged')); await refresh() }} />}
    {admin && moving && tree && <MoveDepartmentDialog nodes={nodes} request={moving} context={context}
      onClose={() => setMoving(null)} onSaved={async count => { setStatus(t('departmentChanged', { count })); await refreshRoster() }}
      onConflict={async () => { setError(t('selectionChanged')); await refresh() }} />}
  </div>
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
