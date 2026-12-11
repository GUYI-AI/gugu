import { useCallback, useDeferredValue, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useAuth } from '@/store/auth'
import { Avatar } from '@/components/Avatar'
import { Button } from '@/components/ui/Button'
import { Unknown } from '@/components/ui/Unknown'
import { SearchField } from '@/components/ui/SearchField'
import { RefreshFailed } from '@/components/ui/RefreshFailed'
import { formatCredits } from '@/lib/billing/spendingPowerCopy'
import { refreshTag, useReplica, valueOf } from '@/lib/replica'
import { useReplicaPages } from '@/lib/replicaPages'
import { useTeamSession } from './context'
import { TEAM, teamPanelDirectoryPage, teamTopupOrdersPage } from './replicas'
import { teamRoleLabel } from './copy'
import { TeamReadingState } from './TeamPrimitives'
import { InlineCap } from './TeamCredits'
import { ModalClose } from '@/components/ui/ModalClose'
import type { ActiveSeat, RosterFilter } from '../../session/shared/team/organization'
import type { TeamDirectoryUsageMember, TeamMonthScope } from '../../session/shared/team/types'
import { TeamRoster, type DrawerChange } from './TeamRoster'
import { MemberUsage } from './TeamRosterParts'
import { TeamTopupDialog } from './TeamTopupDialog'
import { TopupRows, TopupHistoryDialog } from './TeamTopupHistory'
import './team.css'

/** The credits destination is unchanged financially until the later billing-data batch. */
export function TeamPage({ section = 'members', onDrawerChange, phone, member, filter }: { section?: 'members' | 'credits'; onDrawerChange?: DrawerChange; phone?: boolean; member?: ActiveSeat; filter?: RosterFilter }) {
  const { user } = useAuth(), session = useTeamSession(), context = session.context
  if (session.status !== 'ready' || !context) return null
  if (section !== 'credits' || context.role === 'member') return <TeamRoster phone={phone} onDrawerChange={onDrawerChange} initialMember={member} initialFilter={filter} />
  return <TeamCreditsPage key={`${user?.id}:${context.team_id}:${context.role}`} onDrawerChange={onDrawerChange} />
}

function TeamCreditsPage({ onDrawerChange }: { onDrawerChange?: DrawerChange }) {
  const { t } = useTranslation('team'), context = useTeamSession().context!
  const [query, setQuery] = useState(''), search = useDeferredValue(query.trim())
  const [cursorPage, setCursorPage] = useState({ search: '', index: 0 }), index = cursorPage.search === search ? cursorPage.index : 0
  const [drawer, setDrawer] = useState<string | null>(null)
  const [topup, setTopup] = useState(false), [history, setHistory] = useState(false)
  const directoryScope = [context.team_id, context.membership_revision, context.role] as const
  const poolReading = useReplica(teamPanelDirectoryPage, [...directoryScope, '', null])
  const directory = useReplicaPages(teamPanelDirectoryPage, [...directoryScope, search], value => value.next_cursor)
  const orders = useReplica(teamTopupOrdersPage, [context.team_id, 3, null])
  const summary = valueOf(poolReading), data = directory.pages[index], rows = data?.members ?? []
  const member = rows.find(value => value.id === drawer)
  const focusedRow = useRef<HTMLTableRowElement | null>(null)
  const closeDrawer = useCallback(() => { setDrawer(null); focusedRow.current?.focus() }, [])
  const drawerOpen = Boolean(member)
  useLayoutEffect(() => {
    if (!drawerOpen) return
    onDrawerChange?.(closeDrawer)
    return () => onDrawerChange?.(null)
  }, [drawerOpen, closeDrawer, onDrawerChange])
  const refresh = () => refreshTag(TEAM)
  const first = directory.first, failed = directory.moreFailed ?? (first.state === 'error' ? first : null)
  const canNext = index + 1 < directory.pages.length || Boolean(directory.more)
  const changePage = (next: number) => {
    if (next >= directory.pages.length) directory.more?.()
    setCursorPage({ index: next, search })
    setDrawer(null)
  }
  return <div className="gg-team-page" data-testid="team-page" data-section="credits">
    <section className="gg-team-credit-summary">
      <div className="gg-team-balance"><div><span>{t('teamCredits')}</span>
        {summary ? <Button variant="ghost" aria-label={t('recharge')} onClick={() => setTopup(true)}><strong>{formatCredits(summary.team_balance_credits)}</strong></Button>
          : <TeamReadingState reading={poolReading} />}
      </div></div>
      <section className="gg-team-recent-topups"><header><h3>{t('recentTopups')}</h3><Button variant="ghost" size="sm" onClick={() => setHistory(true)}>{t('topupHistory')}</Button></header>
        {orders.state !== 'value' ? <TeamReadingState reading={orders} /> : <><RefreshFailed reading={orders} />
          <div className="gg-team-lines"><TopupRows orders={orders.value.orders} />{!orders.value.orders.length && <span>{t('noTopups')}</span>}</div></>}
      </section>
    </section>
    <div className="gg-team-toolbar">
      <h3>{t('memberMonthlyUsage')}</h3>
      <SearchField placeholder={t('searchNameNumberOrEmail')} value={query}
        onChange={event => { setQuery(event.target.value); setDrawer(null) }} />
    </div>
    {data && <RefreshFailed reading={first} />}
    <div className="gg-team-table-scroll">
      <table className="gg-team-table"><thead><tr><th>{t('memberList')}</th>
        <th className="gg-team-role-column">{t('memberRole')}</th><th className="gg-team-usage-column">{t('monthCredits')}</th>
      </tr></thead><tbody aria-busy={!data}>
        {!data && !failed && Array.from({ length: 6 }, (_, n) => <tr key={n} aria-hidden="true">
          <td><Unknown className="h-4 w-28" /></td><td><Unknown className="h-4 w-12" /></td><td><Unknown className="h-4 w-24" /></td>
        </tr>)}
        {rows.map(value => <tr key={value.id} className="gg-team-member" tabIndex={0}
          onClick={event => { focusedRow.current = event.currentTarget; setDrawer(value.id) }}
          onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
            event.preventDefault(); focusedRow.current = event.currentTarget; setDrawer(value.id)
          } }}>
          <td><div className="gg-team-person"><Avatar name={value.name} avatarUrl={value.avatar} seed={value.identity_id} isAgent={false} size="sm" />
            <div><strong title={value.name}>{value.name}</strong><span>{value.email}</span></div></div></td>
          <td><span className="gg-team-role">{teamRoleLabel(value.role, t)}</span></td>
          <td><MemberUsage member={{ ...value, member_id: value.id, scope: data!.scope }} /></td>
        </tr>)}
      </tbody></table>
      {!data ? failed ? <TeamReadingState reading={failed} /> : <span className="sr-only" role="status">{t('loading')}</span>
        : !rows.length && <div className="gg-team-state">{t(search ? 'noResults' : 'noMembers')}</div>}
      {directory.moreFailed && <RefreshFailed reading={directory.moreFailed} />}
    </div>
    <footer className="gg-team-pagination"><span>{data ? t('pageTotal', { start: rows.length ? index * 10 + 1 : 0, end: index * 10 + rows.length, count: data.matching_count }) : ''}</span>
      <Button variant="ghost" size="sm" disabled={index === 0} onClick={() => changePage(index - 1)}>{t('pagePrevious')}</Button>
      <Button variant="ghost" size="sm" disabled={!canNext || directory.loadingMore || !data} onClick={() => changePage(index + 1)}>{t('pageNext')}</Button>
    </footer>
    {member && data && <LegacyCreditDrawer member={member} scope={data.scope} onClose={closeDrawer} onSaved={refresh} />}
    {topup && <TeamTopupDialog onClose={() => setTopup(false)} onSettled={refresh} />}
    {history && <TopupHistoryDialog teamId={context.team_id} onClose={() => setHistory(false)} />}
  </div>
}

function LegacyCreditDrawer({ member, scope, onClose, onSaved }: {
  member: TeamDirectoryUsageMember; scope: TeamMonthScope; onClose: () => void; onSaved: () => Promise<void>
}) {
  const { t } = useTranslation('team')
  return <aside className="gg-team-drawer" aria-label={member.name}>
    <header><h3>{member.name}</h3><ModalClose label={t('close')} onClose={onClose} /></header>
    <div className="gg-team-person"><Avatar name={member.name} avatarUrl={member.avatar} seed={member.identity_id} isAgent={false} size="lg" />
      <div><strong>{member.name}</strong><span>{teamRoleLabel(member.role, t)}</span></div></div>
    {member.email && <div className="gg-team-value-row">{member.email}</div>}
    <div className="gg-team-value-row"><span>{t('monthUsed')}</span><strong>{formatCredits(member.used_credits)}</strong></div>
    <InlineCap key={member.id} target={{ ...member, member_id: member.id, scope }} onSaved={onSaved} />
  </aside>
}
