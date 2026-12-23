import { useCallback, useDeferredValue, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useAuth } from '@gugu/edition-api/store/auth'
import { Avatar } from '@gugu/edition-api/components/Avatar'
import { Button } from '@gugu/edition-api/components/ui/Button'
import { Unknown } from '@gugu/edition-api/components/ui/Unknown'
import { SearchField } from '@gugu/edition-api/components/ui/SearchField'
import { RefreshFailed } from '@gugu/edition-api/components/ui/RefreshFailed'
import { formatCredits } from '@gugu/edition-api/lib/billing/spendingPowerCopy'
import { refreshTag, useReplica, valueOf } from '@gugu/edition-api/lib/replica'
import { useTeamSession } from './context'
import { TEAM, teamDepartments, teamDirectoryPage, teamTopupOrdersPage, teamUsageRanking } from './replicas'
import { teamRoleLabel } from './copy'
import { TeamReadingState, TeamReadFailed } from './TeamPrimitives'
import { InlineCap } from './TeamCredits'
import { ModalClose } from '@gugu/edition-api/components/ui/ModalClose'
import type { ActiveSeat, RosterFilter } from '../domain/organization'
import type { RankedTeamMember } from '../domain/types'
import { TeamRoster, type DrawerChange } from './TeamRoster'
import { MemberUsage, RosterPager } from './TeamRosterParts'
import { MemberDepartmentSummary } from './TeamDepartmentMembership'
import { RosterFilterControl } from './TeamRosterFilters'
import { useSeat } from './seatLookup'
import { TeamTopupDialog } from './TeamTopupDialog'
import { canOpenTeamPayment } from './topup-checkout'
import { TopupRows, TopupHistoryDialog } from './TeamTopupHistory'
import './team.css'

export function TeamPage({ section = 'members', onDrawerChange, phone, member, filter }: { section?: 'members' | 'credits'; onDrawerChange?: DrawerChange; phone?: boolean; member?: ActiveSeat; filter?: RosterFilter }) {
  const { user } = useAuth(), session = useTeamSession(), context = session.context
  if (session.status !== 'ready' || !context) return null
  if (section !== 'credits' || context.role === 'member') return <TeamRoster phone={phone} onDrawerChange={onDrawerChange} initialMember={member} initialFilter={filter} />
  return <TeamCreditsPage key={`${user?.id}:${context.team_id}:${context.role}`} onDrawerChange={onDrawerChange} phone={Boolean(phone)} />
}

function TeamCreditsPage({ phone, onDrawerChange }: { phone: boolean; onDrawerChange?: DrawerChange }) {
  const { t, i18n } = useTranslation('team'), context = useTeamSession().context!
  const [query, setQuery] = useState(''), search = useDeferredValue(query.trim().normalize())
  const [filter, setFilter] = useState<RosterFilter>({}), [page, setPage] = useState(1)
  const [drawer, setDrawer] = useState<string | null>(null)
  const [topup, setTopup] = useState(false), [history, setHistory] = useState(false)
  const directoryScope = [context.team_id, context.membership_revision, context.role] as const
  const poolReading = useReplica(teamDirectoryPage, [...directoryScope])
  const departments = useReplica(teamDepartments, [context.team_id, context.membership_revision])
  const ranking = useReplica(teamUsageRanking, [...directoryScope, { ...filter, ...(search ? { query: search } : {}) }, page])
  const orders = useReplica(teamTopupOrdersPage, [context.team_id, 3, null])
  const summary = valueOf(poolReading), data = valueOf(ranking), rows = data?.rows ?? [], tree = valueOf(departments)
  const member = rows.find(value => value.member_id === drawer)
  const focusedRow = useRef<HTMLTableRowElement | null>(null)
  const closeDrawer = useCallback(() => { setDrawer(null); focusedRow.current?.focus() }, [])
  const drawerOpen = Boolean(member)
  useLayoutEffect(() => {
    if (!drawerOpen) return
    onDrawerChange?.(closeDrawer)
    return () => onDrawerChange?.(null)
  }, [drawerOpen, closeDrawer, onDrawerChange])
  const refresh = () => refreshTag(TEAM)
  const changePage = (next: number) => { setPage(next); setDrawer(null) }
  return <div className="gg-team-page" data-testid="team-page" data-section="credits">
    <section className="gg-team-credit-summary">
      <div className="gg-team-balance"><div><span>{t('teamCredits')}</span>
        {!summary ? <TeamReadingState reading={poolReading} />
          : canOpenTeamPayment() ? <Button variant="ghost" aria-label={t('recharge')} onClick={() => setTopup(true)}><strong>{formatCredits(summary.team_balance_credits)}</strong></Button>
            : <strong>{formatCredits(summary.team_balance_credits)}</strong>}
      </div></div>
      <section className="gg-team-recent-topups"><header><h3>{t('recentTopups')}</h3><Button variant="ghost" size="sm" onClick={() => setHistory(true)}>{t('topupHistory')}</Button></header>
        {orders.state !== 'value' ? <TeamReadingState reading={orders} /> : <><RefreshFailed reading={orders} />
          <div className="gg-team-lines"><TopupRows orders={orders.value.orders} />{!orders.value.orders.length && <span>{t('noTopups')}</span>}</div></>}
      </section>
    </section>
    <div className="gg-team-toolbar gg-team-rank-filter">
      <h3>{t('memberMonthlyUsage')}</h3>
      <SearchField placeholder={t('searchName')} value={query} maxLength={254}
        onChange={event => { setQuery(event.target.value); changePage(1) }} />
      <RosterFilterControl kind="department" filter={filter} nodes={tree?.nodes} phone={phone} disabled={!tree}
        onChange={value => { setFilter(value); changePage(1) }} />
      <span>{t('usageOrder')}</span>
    </div>
    <TeamReadFailed reading={departments} />
    {data && <RefreshFailed reading={ranking} />}
    <div className="gg-team-table-scroll">
      <table className="gg-team-table gg-team-ranking"><thead><tr>
        <th>{t('usageRank')}</th><th>{t('memberList')}</th><th>{t('department')}</th>
        <th className="gg-team-usage-column">{t('usageAndCap')}</th><th>{t('agents')}</th>
      </tr></thead><tbody aria-busy={!data && ranking.state !== 'error'}>
        {ranking.state === 'unknown' && Array.from({ length: 6 }, (_, n) => <tr key={n} aria-hidden="true">
          <td colSpan={5}><Unknown className="h-4 w-28" /></td>
        </tr>)}
        {rows.map(value => <tr key={value.member_id} className="gg-team-member" tabIndex={0}
          onClick={event => { focusedRow.current = event.currentTarget; setDrawer(value.member_id) }}
          onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
            event.preventDefault(); event.currentTarget.click()
          } }}>
          <td>{value.rank}</td>
          <td><div className="gg-team-person"><Avatar name={value.name} avatarUrl={value.avatar} seed={value.member_id} isAgent={false} size="sm" />
            <div><strong title={value.name}>{value.name}</strong>
              {phone && tree && <MemberDepartmentSummary member={value} nodes={tree.nodes} />}</div></div></td>
          <td>{!phone && tree && <MemberDepartmentSummary member={value} nodes={tree.nodes} />}</td>
          <td>{phone && value.cap_credits === null ? <span className="gg-team-member-usage">{t('monthUsage', { used: formatCredits(value.used_credits) })}</span>
            : <MemberUsage member={value} panel />}</td>
          <td>{typeof value.agents === 'number' ? value.agents.toLocaleString(i18n.resolvedLanguage) : t(`agentBucket_${value.agents}`)}</td>
        </tr>)}
      </tbody></table>
      {ranking.state === 'error' ? <TeamReadingState reading={ranking} /> : data && !rows.length &&
        <div className="gg-team-state">{t(search || filter.unit_ids?.length || filter.include_unassigned ? 'noResults' : 'noMembers')}</div>}
    </div>
    <RosterPager page={page} size={10} total={data?.total_count} onPage={changePage} compact={phone} unit="people" />
    {member && <CreditDrawer member={member} onClose={closeDrawer} onSaved={refresh} />}
    {topup && <TeamTopupDialog onClose={() => setTopup(false)} onSettled={refresh} />}
    {history && <TopupHistoryDialog teamId={context.team_id} onClose={() => setHistory(false)} />}
  </div>
}

function CreditDrawer({ member, onClose, onSaved }: {
  member: RankedTeamMember; onClose: () => void; onSaved: () => Promise<void>
}) {
  const { t } = useTranslation('team')
  const context = useTeamSession().context!
  const { seat, reading } = useSeat(context, { id: member.member_id, query: member.name })
  return <aside className="gg-team-drawer" aria-label={member.name}>
    <header><h3>{member.name}</h3><ModalClose label={t('close')} onClose={onClose} /></header>
    <div className="gg-team-person"><Avatar name={member.name} avatarUrl={member.avatar} seed={seat?.identity_id ?? member.member_id} isAgent={false} size="lg" />
      <div><strong>{member.name}</strong>{seat && <span>{teamRoleLabel(seat.role, t)}</span>}</div></div>
    <TeamReadFailed reading={reading} />
    {seat?.email && <div className="gg-team-value-row">{seat.email}</div>}
    <div className="gg-team-value-row"><span>{t('monthUsed')}</span><strong>{formatCredits(member.used_credits)}</strong></div>
    <InlineCap key={member.member_id} target={member} onSaved={onSaved} />
  </aside>
}
