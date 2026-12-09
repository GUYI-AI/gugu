import { useDeferredValue, useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useAuth } from '@/store/auth'
import { Avatar } from '@/components/Avatar'
import { Button } from '@/components/ui/Button'
import { Unknown } from '@/components/ui/Unknown'
import { ModalClose } from '@/components/ui/ModalClose'
import { Field } from '@/components/ui/Field'
import { SearchField } from '@/components/ui/SearchField'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { RefreshFailed } from '@/components/ui/RefreshFailed'
import { useBackLayer } from '@/components/ui/sheetStack'
import { formatCredits } from '@/lib/billing/spendingPowerCopy'
import { creditUnits } from '@gugu/core/billing/creditAmount'
import { refreshTag, useReplica } from '@/lib/replica'
import { useReplicaPages } from '@/lib/replicaPages'
import { useTeamSession } from './context'
import { TEAM, teamPanelDirectoryPage, teamPanelMembersPage, teamTopupOrdersPage } from './replicas'
import { teamRoleLabel } from './copy'
import { TeamCheckbox, TeamReadingState } from './TeamPrimitives'
import { CapDialog, InlineCap, type CapTarget } from './TeamCredits'
import { TeamMemberCommandDialog, TeamMemberMenu, type TeamMemberCommand } from './TeamMembers'
import { TeamInviteDialog } from './TeamInviteDialog'
import { TeamTopupDialog } from './TeamTopupDialog'
import { TopupRows, TopupHistoryDialog } from './TeamTopupHistory'
import type { TeamDirectoryUsageMember, TeamMember } from './types'
import './team.css'

type ListState = 'active' | 'invited' | 'disabled'

/** Identity-keyed feature boundary: selection, drawer, paging and unsent edits never cross accounts. */
export function TeamPage(props: { section?: 'members' | 'credits'; onDrawerChange?: (open: boolean) => void }) {
  const { user } = useAuth(), session = useTeamSession()
  if (session.status !== 'ready' || !session.context) return null
  return <TeamPageContent key={`${user?.id}:${session.context.team_id}:${session.context.role}`} {...props} />
}

function TeamPageContent({ section = 'members', onDrawerChange }: { section?: 'members' | 'credits'; onDrawerChange?: (open: boolean) => void }) {
  const { t } = useTranslation('team'), session = useTeamSession(), context = session.context!
  const admin = context.role !== 'member'
  const [query, setQuery] = useState(''), [state, setState] = useState<ListState>('active')
  const [pageState, setPage] = useState({ search: '', state: 'active' as ListState, index: 0 })
  const search = useDeferredValue(query.trim())
  const page = pageState.search === search && pageState.state === state ? pageState.index : 0
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [error, setError] = useState(''), [drawer, setDrawer] = useState<string | null>(null)
  const [editing, setEditing] = useState<CapTarget[] | null>(null)
  const [command, setCommand] = useState<{ member: TeamMember; action: TeamMemberCommand } | null>(null)
  const [email, setEmail] = useState(''), [inviting, setInviting] = useState<string | null>(null)
  const [topup, setTopup] = useState(false), [history, setHistory] = useState(false)
  const directory = useReplicaPages(teamPanelDirectoryPage, [context.team_id, context.membership_revision, context.role, search], value => value.next_cursor)
  const invited = useReplicaPages(teamPanelMembersPage, admin ? [context.team_id, 'invited' as const] : null, value => value.next_cursor)
  const disabled = useReplicaPages(teamPanelMembersPage, admin ? [context.team_id, 'disabled' as const] : null, value => value.next_cursor)
  const orders = useReplica(teamTopupOrdersPage, admin && section === 'credits' ? [context.team_id, 3, null] : null)
  const summary = directory.pages[0], allRows = directory.pages.flatMap(value => value.members)
  const list = state === 'active' ? directory : state === 'invited' ? invited : disabled
  const rows = list.pages[page]?.members ?? [], member = allRows.find(value => value.id === drawer)
  const selectedRows = allRows.filter(value => selected.has(value.id))
  const targets = (values: TeamDirectoryUsageMember[]): CapTarget[] => values.map(value => ({ member_id: value.id,
    name: value.name, used_credits: value.used_credits, cap_credits: value.cap_credits, cap_revision: value.cap_revision, scope: summary!.scope }))
  const focusedRow = useRef<HTMLTableRowElement | null>(null)
  const closeDrawer = () => { setDrawer(null); focusedRow.current?.focus() }
  const drawerOpen = Boolean(member)
  useEffect(() => { onDrawerChange?.(drawerOpen); return () => onDrawerChange?.(false) }, [drawerOpen, onDrawerChange])
  const drawerIsTop = useBackLayer(member ? closeDrawer : undefined)
  useEffect(() => {
    if (!drawerOpen) return
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && drawerIsTop()) { event.preventDefault(); event.stopPropagation(); setDrawer(null); focusedRow.current?.focus() }
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [drawerOpen, drawerIsTop])
  const refresh = async () => { setSelected(new Set()); setPage({ search, state, index: 0 }); await refreshTag(TEAM) }
  const menu = (value: TeamMember, row?: ReactElement, onCap?: () => void) => <TeamMemberMenu member={value} row={row} onCap={onCap}
    onCommand={action => setCommand({ member: value, action })} onChanged={refresh} onError={setError} />
  const count = (value: ListState) => {
    if (value === 'active') return summary?.total_count ?? '…'
    const valueList = value === 'invited' ? invited : disabled
    if (valueList.first.state !== 'value') return '…'
    return `${valueList.pages.reduce((n, item) => n + item.members.length, 0)}${valueList.pages.at(-1)?.next_cursor ? '+' : ''}`
  }
  const pageTo = (index: number) => {
    if (index >= list.pages.length) list.more?.()
    setPage({ search, state, index })
  }
  const canNext = page + 1 < list.pages.length || Boolean(list.more)
  const pageReady = Boolean(list.pages[page])
  const unreadable = list.moreFailed ?? (list.first.state === 'error' ? list.first : null)
  const start = page * 10 + (rows.length ? 1 : 0), end = page * 10 + rows.length
  const total = state === 'active' ? summary?.matching_count : !list.pages.at(-1)?.next_cursor && !list.loadingMore
    ? list.pages.reduce((n, item) => n + item.members.length, 0) : undefined
  const choose = (ids: string[], checked: boolean) => setSelected(previous => {
    const next = new Set(previous); ids.forEach(id => { if (checked) next.add(id); else next.delete(id) }); return next
  })
  const openMember = (id: string, row: HTMLTableRowElement) => { focusedRow.current = row; setDrawer(id) }
  return <div className="gg-team-page" data-testid="team-page" data-section={section}>
    {section === 'credits' && <section className="gg-team-credit-summary" data-admin={admin || undefined}>
      <div className="gg-team-balance"><div><span>{t('teamCredits')}</span>
        {summary ? admin ? <Button variant="ghost" aria-label={t('recharge')} onClick={() => setTopup(true)}><strong>{formatCredits(summary.team_balance_credits)}</strong></Button>
          : <strong>{formatCredits(summary.team_balance_credits)}</strong> : <TeamReadingState reading={directory.first} />}
      </div></div>
      {admin && <section className="gg-team-recent-topups"><header><h3>{t('recentTopups')}</h3><Button variant="ghost" size="sm" onClick={() => setHistory(true)}>{t('topupHistory')}</Button></header>
        {orders.state !== 'value' ? <TeamReadingState reading={orders} /> : <><RefreshFailed reading={orders} />
          <div className="gg-team-lines"><TopupRows orders={orders.value.orders} />{!orders.value.orders.length && <span>{t('noTopups')}</span>}</div></>}
      </section>}
    </section>}
    <div className="gg-team-toolbar">
      {section === 'members' ? <SegmentedTabs value={state} onChange={value => { setState(value); setDrawer(null); setSelected(new Set()); setError('');
        if (value !== 'active') void teamPanelMembersPage.refresh(context.team_id, value) }} ariaLabel={t('memberList')}
        items={(admin ? ['active', 'invited', 'disabled'] as const : ['active'] as const).map(value => ({ value, label: `${t(value)} ${count(value)}` }))} />
        : <h3>{t('memberMonthlyUsage')}</h3>}
      {state === 'active' && <SearchField placeholder={t(admin ? 'searchNameNumberOrEmail' : 'searchNameOrNumber')} value={query}
        onChange={event => { setQuery(event.target.value); setSelected(new Set()); setDrawer(null) }} />}
      {state === 'invited' && admin && <form onSubmit={event => { event.preventDefault(); if (email.trim()) setInviting(email.trim()) }}>
        <Field.Root><Field.Input type="email" required aria-label={t('memberEmail')} placeholder={t('inviteInline')} value={email} onChange={event => setEmail(event.target.value)} /></Field.Root>
      </form>}
    </div>
    {admin && selected.size > 0 && <div className="gg-team-bulk"><TeamCheckbox checked onChange={() => setSelected(new Set())} label={t('cancel')} />
      <span>{t('selectedCount', { count: selected.size })}</span><Button size="sm" onClick={() => {
        if (selected.size > 100) setError(t('bulkTooMany')); else setEditing(targets(selectedRows))
      }}>{t('setCap')}</Button></div>}
    {error && <p role="alert" className="gg-team-error">{error}</p>}
    <RefreshFailed reading={list.first} />
    <div className="gg-team-table-scroll">
      <table className="gg-team-table"><thead><tr>
        {admin && state === 'active' && <th className="gg-team-select"><TeamCheckbox checked={rows.length > 0 && rows.every(value => selected.has(value.id))}
          indeterminate={rows.some(value => selected.has(value.id)) && !rows.every(value => selected.has(value.id))}
          onChange={checked => choose(rows.map(value => value.id), checked)} label={t('selectPage')} /></th>}
        <th>{t('memberList')}</th><th className="gg-team-role-column">{t('memberRole')}</th><th className="gg-team-usage-column">{state === 'active' ? t('monthCredits') : ''}</th>{admin && <th className="gg-team-actions" />}
      </tr></thead><tbody aria-busy={!pageReady}>
        {!pageReady && !unreadable && Array.from({ length: 6 }, (_, index) => <tr key={index} aria-hidden="true">
          {admin && state === 'active' && <td><Unknown className="h-4 w-4" /></td>}
          <td><Unknown className="h-4 w-28" /></td><td><Unknown className="h-4 w-12" /></td><td><Unknown className="h-4 w-24" /></td>{admin && <td />}
        </tr>)}
        {pageReady && rows.map(value => {
          const active = state === 'active' ? value as TeamDirectoryUsageMember : null
          const actionable = admin && value.email ? { ...value, state, email: value.email } as TeamMember : null
          const cap = active ? () => setEditing(targets([active])) : undefined
          const row = <tr key={value.id} className="gg-team-member" tabIndex={active ? 0 : undefined}
            onClick={event => { if (active && !(event.target as HTMLElement).closest('button,input,[role=menuitem]')) openMember(value.id, event.currentTarget) }}
            onKeyDown={event => { if (active && event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); openMember(value.id, event.currentTarget) } }}>
            {admin && active && <td className="gg-team-select"><TeamCheckbox checked={selected.has(value.id)} label={t('selectMember', { name: value.name })} onChange={checked => choose([value.id], checked)} /></td>}
            <td><div className="gg-team-person"><Avatar name={value.name} avatarUrl={active?.avatar} seed={value.identity_id ?? value.id} isAgent={false} size="sm" />
              <div><strong title={value.name}>{value.name}</strong><span>{admin ? value.email : active?.gugu_number == null ? t('guguNumberUnassigned') : t('guguNumberValue', { number: active.gugu_number })}</span></div></div></td>
            <td><span className="gg-team-role">{teamRoleLabel(value.role, t)}</span></td>
            <td>{active && <MemberUsage member={active} />}</td>
            {admin && <td className="gg-team-actions">{actionable && menu(actionable, undefined, cap)}</td>}
          </tr>
          return actionable ? <TeamMemberMenu key={value.id} member={actionable} row={row} onCap={cap} onCommand={action => setCommand({ member: actionable, action })} onChanged={refresh} onError={setError} /> : row
        })}
      </tbody></table>
      {!pageReady ? unreadable ? <TeamReadingState reading={unreadable} /> : <span className="sr-only" role="status">{t('loading')}</span>
        : !rows.length && <div className="gg-team-state">{t(search ? 'noResults' : 'noMembers')}</div>}
      {list.moreFailed && <RefreshFailed reading={list.moreFailed} />}
    </div>
    <footer className="gg-team-pagination"><span>{pageReady ? t(total === undefined ? 'pageRange' : 'pageTotal', { start, end, count: total }) : ''}</span>
      <Button variant="ghost" size="sm" disabled={page === 0} onClick={() => pageTo(page - 1)}>{t('pagePrevious')}</Button>
      <Button variant="ghost" size="sm" disabled={!canNext || list.loadingMore || !pageReady} onClick={() => pageTo(page + 1)}>{t('pageNext')}</Button>
    </footer>
    {member && <aside className="gg-team-drawer" aria-label={member.name}>
      <header><h3>{member.name}</h3><ModalClose label={t('close')} onClose={closeDrawer} /></header>
      <div className="gg-team-person"><Avatar name={member.name} avatarUrl={member.avatar} seed={member.identity_id} size="lg" /><div><strong>{member.name}</strong><span>{teamRoleLabel(member.role, t)}</span></div></div>
      {admin && member.email && <div className="gg-team-value-row">{member.email}</div>}
      <div className="gg-team-value-row"><span>{t('monthUsed')}</span><strong>{formatCredits(member.used_credits)}</strong></div>
      <InlineCap key={member.id} target={targets([member])[0]} editable={admin} onSaved={refresh} />
    </aside>}
    {admin && topup && <TeamTopupDialog onClose={() => setTopup(false)} onSettled={refresh} />}
    {admin && history && <TopupHistoryDialog teamId={context.team_id} onClose={() => setHistory(false)} />}
    {admin && inviting && <TeamInviteDialog initialEmail={inviting} onClose={() => setInviting(null)} onSaved={async () => { setEmail(''); await refresh() }} />}
    {admin && command && <TeamMemberCommandDialog member={command.member} action={command.action} onClose={() => setCommand(null)} onChanged={refresh} />}
    {admin && editing && <CapDialog targets={editing} onClose={() => setEditing(null)} onSaved={refresh} />}
  </div>
}

function MemberUsage({ member }: { member: TeamDirectoryUsageMember }) {
  const { t } = useTranslation('team'), cap = member.cap_credits
  return <span className="gg-team-member-usage"><span>{formatCredits(member.used_credits)} / {cap === null ? t('usedUncapped') : formatCredits(cap)}</span>
    <progress aria-label={t('memberUsage', { name: member.name })} value={cap === null ? 0 : creditUnits(cap) === 0n ? 1 : Math.min(1, Number(member.used_credits) / Number(cap))} max={1} /></span>
}
