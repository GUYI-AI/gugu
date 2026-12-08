import { TeamTopupDialog } from './TeamTopupDialog'
import { useDeferredValue, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useAuth } from '@/store/auth'
import { Avatar } from '@/components/Avatar'
import { Button } from '@/components/ui/Button'
import { IconButton } from '@/components/ui/IconButton'
import { SearchField } from '@/components/ui/SearchField'
import { SegmentedTabs } from '@/components/ui/SegmentedTabs'
import { DropdownMenu, MenuItem } from '@/components/ui/Menu'
import { SettingsGroup, SettingsNote, SettingsPage, SettingsRow } from '@/components/settings/SettingsPrimitives'
import { MoreHorizontal } from '@/lib/icons'
import { formatCredits } from '@/lib/billing/spendingPowerCopy'
import { creditUnits } from '@gugu/core/billing/creditAmount'
import { useTeamSession } from './context'
import { refreshTag, useReplica } from '@/lib/replica'
import { useReplicaPages } from '@/lib/replicaPages'
import { RefreshFailed } from '@/components/ui/RefreshFailed'
import { TEAM, followDirectory, teamDirectoryPage, teamMembersPage, teamTopupOrdersPage } from './replicas'
import { teamFailureCopy, teamMoney, teamRoleLabel } from './copy'
import { TeamCheckbox, TeamDialog, TeamReadingState } from './TeamPrimitives'
import { CapDialog, type CapTarget } from './TeamCredits'
import { TeamMemberCommandDialog, TeamMemberMenu, type TeamMemberCommand } from './TeamMembers'
import { TeamInviteDialog } from './TeamMemberCommands'
import type { TeamDirectoryUsageMember, TeamMember, TeamTopupRecord } from './types'
import { TeamMapEntry } from './TeamMapEntry'
import './team.css'

type ListState = 'active' | 'invited' | 'disabled'

/** Top-ups as lines: when, how much, what it cost; the state only when the money did not simply arrive. */
function TopupRows({ orders }: { orders: TeamTopupRecord[] }) {
  const { t, i18n } = useTranslation('team')
  const date = new Intl.DateTimeFormat(i18n.resolvedLanguage, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Shanghai' })
  return <>{orders.map(order => <div className="gg-team-line" key={order.out_trade_no}>
    <span>{date.format(new Date(order.created_at))}{order.status !== 'paid' && ` ${t(order.status === 'refunded' ? 'orderRefunded' : 'orderPartiallyRefunded')}`}</span>
    <span>{t('topupCredits', { count: Number(order.credits) })}</span><span>{teamMoney(order.amount_cny, i18n.language)}</span>
  </div>)}</>
}

function TopupHistoryDialog({ teamId, onClose }: { teamId: string; onClose: () => void }) {
  const { t } = useTranslation('team')
  const list = useReplicaPages(teamTopupOrdersPage, [teamId, 50], page => page.next_cursor)
  return <TeamDialog title={t('topupHistory')} onClose={onClose}>
    {list.first.state !== 'value' ? <TeamReadingState reading={list.first} />
      : <div className="gg-team-lines"><TopupRows orders={list.pages.flatMap(page => page.orders)} /></div>}
    {list.moreFailed && <RefreshFailed reading={list.moreFailed} />}
    {(list.more || list.loadingMore) && <Button disabled={list.loadingMore} onClick={() => list.more?.()}>{t('more')}</Button>}
  </TeamDialog>
}

export function TeamPage() {
  const { t } = useTranslation('team'), { user } = useAuth(), session = useTeamSession()
  const context = session.context, admin = session.status === 'ready' && context?.role !== 'member'
  const [topup, setTopup] = useState(false), [history, setHistory] = useState(false), [invite, setInvite] = useState(false)
  const [query, setQuery] = useState(''), [state, setState] = useState<ListState>('active'), [error, setError] = useState('')
  const [bulk, setBulk] = useState(false), [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [command, setCommand] = useState<{ member: TeamMember; action: TeamMemberCommand } | null>(null), [editing, setEditing] = useState<CapTarget[] | null>(null)
  const search = useDeferredValue(query.trim())
  const directory = useReplicaPages(teamDirectoryPage,
    session.status === 'ready' && context ? [context.team_id, context.membership_revision, context.role, search] : null,
    page => page.next_cursor)
  const followed = admin ? context?.team_id : undefined
  const invited = useReplicaPages(teamMembersPage, followed !== undefined ? [followed, 'invited' as const] : null, page => page.next_cursor)
  const disabled = useReplicaPages(teamMembersPage, followed !== undefined ? [followed, 'disabled' as const] : null, page => page.next_cursor)
  const orders = useReplica(teamTopupOrdersPage, followed !== undefined ? [followed, 3, null] : null)
  useEffect(() => followed ? followDirectory(followed) : undefined, [followed])
  if (session.status !== 'ready' || !context) return null
  const summary = directory.pages[0], rows = directory.pages.flatMap(page => page.members)
  const others = { invited, disabled }
  const count = (value: ListState) => value === 'active' ? summary?.total_count ?? 0 : others[value].pages.flatMap(page => page.members).length
  const tabs = (['active', 'invited', 'disabled'] as const).filter(value => value === 'active' || value === state || count(value) > 0)
  const list = state === 'active' ? directory : others[state]
  const targets = (members: TeamDirectoryUsageMember[]): CapTarget[] => members.map(member => ({
    member_id: member.id, name: member.name, used_credits: member.used_credits, cap_credits: member.cap_credits,
    cap_revision: member.cap_revision, scope: summary!.scope,
  }))
  const refresh = async () => { setSelected(new Set()); await refreshTag(TEAM) }
  const leaveBulk = () => { setBulk(false); setSelected(new Set()) }
  const selectedRows = rows.filter(member => selected.has(member.id))
  const own = rows.find(member => member.identity_id === user?.id)
  const stop = summary && creditUnits(summary.team_balance_credits) <= 0n ? 'team_credits_exhausted' : own?.stop_reason
  const recent = orders.state === 'value' ? orders.value : undefined
  const menu = (member: TeamMember, onCap?: () => void) => <TeamMemberMenu member={member} onCap={onCap} onChanged={refresh} onError={setError}
    onCommand={action => setCommand({ member, action })} />
  return <SettingsPage className="gg-team-settings" data-testid="team-page">
    <SettingsGroup presentation="summary" title={t('teamCredits')}
      actions={recent?.next_cursor && <Button variant="ghost" size="sm" onClick={() => setHistory(true)}>{t('topupHistory')}</Button>}>
      <div className="gg-team-balance">
        <div><strong>{summary && formatCredits(summary.team_balance_credits)}</strong>
          <SettingsNote tone={stop ? 'danger' : undefined} role={stop ? 'status' : undefined}>{stop ? teamFailureCopy(stop, t) : t('poolRule')}</SettingsNote></div>
        {admin && <Button variant="primary" onClick={() => setTopup(true)}>{t('recharge')}</Button>}
      </div>
      {recent && recent.orders.length > 0 && <div className="gg-team-lines"><TopupRows orders={recent.orders} /></div>}
    </SettingsGroup>
    {/* The member card scrolls independently and reads the next page near its end. */}
    <SettingsGroup className="gg-team-members" onScrollCapture={event => {
      const card = event.target as HTMLElement
      // Scroll events from dialogs opened by toolbar actions also bubble through this React tree.
      if (event.currentTarget.contains(card) && card.scrollHeight - card.scrollTop - card.clientHeight < 80 && list.more) list.more()
    }}
      title={tabs.length > 1 ? <SegmentedTabs value={state} onChange={value => { setState(value); leaveBulk(); if (value !== 'active') void teamMembersPage.refresh(context.team_id, value) }} ariaLabel={t('memberList')}
        items={tabs.map(value => ({ value, label: `${t(value)} ${count(value)}` }))} />
        : <>{t('memberList')}{summary && <span className="gg-team-count"> {summary.total_count}</span>}</>}
      actions={bulk ? <>
        <TeamCheckbox checked={rows.length > 0 && selectedRows.length === rows.length} disabled={rows.length > 100} label={t('selectLoaded')}
          onChange={checked => setSelected(checked ? new Set(rows.map(row => row.id)) : new Set())} />
        <span>{t('selectedCount', { count: selectedRows.length })}</span>
        <Button size="sm" disabled={!selectedRows.length} onClick={() => setEditing(targets(selectedRows))}>{t('setCap')}</Button>
        <Button size="sm" variant="ghost" onClick={leaveBulk}>{t('cancel')}</Button>
      </> : <>
        <TeamMapEntry key={JSON.stringify([context.member_identity_id, context.team_id, context.membership_revision, context.role])} context={context} />
        {admin && <Button size="sm" variant="ghost" onClick={() => setInvite(true)}>{t('addMember')}</Button>}
        {admin && state === 'active' && <DropdownMenu.Root>
          <DropdownMenu.Trigger render={<IconButton size="sm" aria-label={t('memberActions')}><MoreHorizontal /></IconButton>} />
          <DropdownMenu.Content><MenuItem onClick={() => setBulk(true)}>{t('bulkCap')}</MenuItem></DropdownMenu.Content>
        </DropdownMenu.Root>}
      </>}
      footer={error && <SettingsNote tone="danger" role="alert">{error}</SettingsNote>}>
      {state === 'active' && (summary?.total_count ?? 0) > 8 && <div className="gg-team-search">
        <SearchField placeholder={t(admin ? 'searchNameNumberOrEmail' : 'searchNameOrNumber')} value={query}
          onChange={event => { setQuery(event.target.value); setSelected(new Set()) }} /></div>}
      <RefreshFailed reading={list.first} />
      {list.first.state !== 'value' ? <TeamReadingState reading={list.first} />
        : state === 'active' ? rows.length === 0 ? <SettingsRow description={t(search ? 'noResults' : 'noMembers')} />
          : rows.map(member => <SettingsRow key={member.id} className="gg-team-member"
            leading={<>{bulk && <TeamCheckbox checked={selected.has(member.id)} disabled={!selected.has(member.id) && selected.size >= 100}
              label={t('selectMember', { name: member.name })} onChange={checked => setSelected(previous => {
                const next = new Set(previous); if (checked) next.add(member.id); else next.delete(member.id); return next
              })} />}<Avatar name={member.name} avatarUrl={member.avatar} seed={member.identity_id} isAgent={false} size="sm" /></>}
            title={member.name}
            description={admin ? member.email : member.gugu_number === null ? t('guguNumberUnassigned') : t('guguNumberValue', { number: member.gugu_number })}
            control={<>
              {member.role !== 'member' && <span className="gg-team-role">{teamRoleLabel(member.role, t)}</span>}
              <span className="gg-team-member-usage">{member.cap_credits === null ? t('monthUsage', { used: formatCredits(member.used_credits) })
                : t('monthRowUsage', { used: formatCredits(member.used_credits), cap: formatCredits(member.cap_credits) })}
                {member.cap_credits !== null && <progress aria-label={t('memberUsage', { name: member.name })}
                  value={creditUnits(member.cap_credits) === 0n ? 1 : Math.min(1, Number(member.used_credits) / Number(member.cap_credits))} max={1} />}</span>
              {admin && member.email && !bulk && menu({ ...member, state: 'active', email: member.email }, () => setEditing(targets([member])))}
            </>} />)
        : others[state].pages.flatMap(page => page.members).map(member => <SettingsRow key={member.id} className="gg-team-member"
          leading={<Avatar name={member.name} seed={member.identity_id ?? member.id} isAgent={false} size="sm" />}
          title={member.name} description={member.email} control={menu(member)} />)}
      {list.moreFailed && <RefreshFailed reading={list.moreFailed} />}
    </SettingsGroup>
    {admin && topup && <TeamTopupDialog key={context.team_id} onClose={() => setTopup(false)} onSettled={refresh} />}
    {admin && history && <TopupHistoryDialog teamId={context.team_id} onClose={() => setHistory(false)} />}
    {admin && invite && <TeamInviteDialog onClose={() => setInvite(false)} onSaved={refresh} />}
    {admin && command && <TeamMemberCommandDialog member={command.member} action={command.action} onClose={() => setCommand(null)} onChanged={refresh} />}
    {admin && editing && <CapDialog targets={editing} onClose={() => setEditing(null)} onSaved={refresh} />}
  </SettingsPage>
}
