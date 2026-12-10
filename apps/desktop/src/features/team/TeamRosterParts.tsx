import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Avatar } from '@/components/Avatar'
import { Button } from '@/components/ui/Button'
import { ModalClose } from '@/components/ui/ModalClose'
import { ChevronLeft, ChevronRight } from '@/lib/icons'
import { RefreshFailed } from '@/components/ui/RefreshFailed'
import { formatCredits } from '@/lib/billing/spendingPowerCopy'
import { creditUnits } from '@gugu/core/billing/creditAmount'
import { useReplica, valueOf } from '@/lib/replica'
import { InlineCap, type CapTarget } from './TeamCredits'
import { TeamReadingState } from './TeamPrimitives'
import { teamBirthGroupAgents, teamBirthGroups } from './replicas'
import { teamRoleLabel } from './copy'
import { departmentPath, type ActiveSeat, type AgentCounts, type BirthGroupScope, type Department } from './organization'
import type { CurrentTeamContext, TeamMemberUsage } from './types'

export function RosterPager({ page, size, total, onPage, compact = false }: {
  page: number; size: number; total?: number; onPage: (page: number) => void; compact?: boolean
}) {
  const { t, i18n } = useTranslation('team')
  const [jump, setJump] = useState('')
  const pages = total === undefined ? 0 : Math.max(1, Math.ceil(total / size))
  const display = new Intl.NumberFormat(i18n.resolvedLanguage)
  const pageKeys = pages <= 7 ? Array.from({ length: pages }, (_, index) => index + 1)
    : [...new Set([1, ...[page - 1, page, page + 1, 2, pages - 1].filter(n => n > 1 && n < pages && (Math.abs(n - page) <= 1 || n === 2 && page <= 2 || n === pages - 1 && page >= pages - 1)).sort((a, b) => a - b), pages])]
  return <footer className="gg-team-pagination" data-compact={compact || undefined}>
    <span>{total === undefined || total === 0 || page > pages ? ' ' : t(compact ? 'groupPageTotal' : 'pageTotal', {
      start: display.format((page - 1) * size + 1), end: display.format(Math.min(page * size, total)), count: total,
    })}</span>
    {pages > 1 && <div className="gg-team-page-buttons">
      <Button variant="ghost" size="sm" aria-label={t('pagePrevious')} disabled={page <= 1} onClick={() => onPage(page - 1)}><ChevronLeft size={15} /></Button>
      {pageKeys.map((key, index) => <PageLink key={key} value={key} current={page} gap={index > 0 && key > pageKeys[index - 1] + 1} onPage={onPage} />)}
      <Button variant="ghost" size="sm" aria-label={t('pageNext')} disabled={page >= pages} onClick={() => onPage(page + 1)}><ChevronRight size={15} /></Button>
      {pages > 7 && !compact && <form className="gg-team-page-jump" onSubmit={event => {
        event.preventDefault()
        const n = Number(jump)
        if (/^[0-9]+$/.test(jump) && Number.isSafeInteger(n) && n >= 1 && n <= pages) { onPage(n); setJump('') }
      }}><label>{t('jumpTo')}<input aria-label={t('jumpToPage')} inputMode="numeric" pattern="[0-9]+" value={jump}
        onChange={event => setJump(event.target.value)} />{t('pageUnit')}</label></form>}
    </div>}
  </footer>
}
function PageLink({ value, current, gap, onPage }: { value: number; current: number; gap: boolean; onPage: (page: number) => void }) {
  const { t, i18n } = useTranslation('team')
  return <>{gap && <span aria-hidden="true">…</span>}<Button variant={current === value ? 'primary' : 'ghost'} size="sm"
    aria-current={current === value ? 'page' : undefined} aria-label={t('pageNumber', { number: value })} onClick={() => onPage(value)}>
    {new Intl.NumberFormat(i18n.resolvedLanguage).format(value)}</Button></>
}

const STATES = ['working', 'waiting', 'idle'] as const
export function AgentStatusBar({ counts, legend = false }: { counts: AgentCounts; legend?: boolean }) {
  const { t, i18n } = useTranslation('team'), fmt = new Intl.NumberFormat(i18n.resolvedLanguage)
  if (!counts.agent_count) return null
  const percent = (value: number) => Math.round(value / counts.agent_count * 100)
  const label = (state: typeof STATES[number]) => t('statusCount', { state: t(state), number: fmt.format(counts[state]), percent: percent(counts[state]) })
  return <div className="gg-team-agent-meter">
    <svg className="gg-team-agent-segments" viewBox="0 0 1000 7" preserveAspectRatio="none" role="img" aria-label={STATES.map(label).join(', ')}>
      {STATES.map((state, index) => {
        const x = STATES.slice(0, index).reduce((n, name) => n + counts[name], 0) / counts.agent_count * 1000
        const width = counts[state] / counts.agent_count * 1000
        return width > 0 && <rect key={state} data-state={state} x={x} width={width} height={7}><title>{label(state)}</title></rect>
      })}
    </svg>
    {legend && <div className="gg-team-agent-legend">{STATES.map(state => <span key={state}><i data-state={state} />{label(state)}</span>)}</div>}
  </div>
}

export function MemberUsage({ member, panel = false }: { member: TeamMemberUsage & { name: string }; panel?: boolean }) {
  const { t } = useTranslation('team'), cap = member.cap_credits
  const fill = cap === null ? 0 : creditUnits(cap) === 0n ? 1 : Math.min(1, Number(member.used_credits) / Number(cap))
  return <span className="gg-team-member-usage">
    {cap !== null && <progress aria-label={t('memberUsage', { name: member.name })} value={fill} max={1} />}
    <span>{formatCredits(member.used_credits)} {cap === null ? t(panel ? 'rosterUncapped' : 'usedUncapped') : '/ ' + formatCredits(cap)}</span>
  </span>
}

export function RosterMemberDrawer({ member, nodes, ownContext, usage, cap, assign, close, refreshCaps }: {
  member: ActiveSeat; nodes: Department[]; ownContext: CurrentTeamContext; usage?: TeamMemberUsage; cap?: CapTarget
  assign?: () => void; close: () => void; refreshCaps: () => Promise<void>
}) {
  const { t } = useTranslation('team')
  const drawerRef = useRef<HTMLElement>(null)
  useLayoutEffect(() => { drawerRef.current?.querySelector<HTMLButtonElement>('[data-testid=page-modal-close]')?.focus() }, [])
  const path = departmentPath(nodes, member.unit_id).join(' › ')
  const department = nodes.find(node => node.id === member.unit_id)?.name ?? (member.unit_id === null ? t('unassignedDepartment') : '—')
  return <aside ref={drawerRef} className="gg-team-drawer gg-team-roster-drawer" aria-label={member.name}>
    <header><Avatar name={member.name} avatarUrl={member.avatar} seed={member.identity_id} isAgent={false} size="lg" /><div>
      <h3>{member.name}</h3>{path && <span title={path}>{path}</span>}</div><ModalClose label={t('close')} onClose={close} /></header>
    {ownContext.role !== 'member' && usage && <div className="gg-team-drawer-credit">
      <span>{t('monthCredits')}</span><div className="gg-team-drawer-cap-line"><strong>{formatCredits(usage.used_credits)}</strong>
        {cap && <><span aria-hidden="true">/</span><InlineCap key={member.id} target={cap} onSaved={refreshCaps} panel /></>}
      </div>{usage.cap_credits !== null && <progress value={creditUnits(usage.cap_credits) === 0n ? 1 : Math.min(1, Number(usage.used_credits) / Number(usage.cap_credits))}
        max={1} aria-label={t('memberUsage', { name: member.name })} />}
      {usage.cap_credits !== null && creditUnits(usage.used_credits) >= creditUnits(usage.cap_credits) && <span className="gg-team-drawer-cap-stop">{t('memberCapUsed')}</span>}
    </div>}
    <div className="gg-team-value-row"><span>{t('department')}</span>{assign ? <Button variant="ghost" size="sm" onClick={assign}>{department}</Button> : <span>{department}</span>}</div>
    <div className="gg-team-value-row"><span>{t('memberRole')}</span><span>{teamRoleLabel(member.role, t)}</span></div>
    <div className="gg-team-value-row"><span>{t('guguNumberLabel')}</span><span>{member.gugu_number ?? t('guguNumberUnassigned')}</span></div>
    {ownContext.role !== 'member' && member.email && <div className="gg-team-value-row"><span>{t('memberEmail')}</span><span>{member.email}</span></div>}
    <MemberAgents member={member} context={ownContext} />
  </aside>
}

function MemberAgents({ member, context }: { member: ActiveSeat; context: CurrentTeamContext }) {
  const { t, i18n } = useTranslation('team'), display = new Intl.NumberFormat(i18n.resolvedLanguage)
  const [page, setPage] = useState(1), [expanded, setExpanded] = useState<string | null>(null)
  const archived = useReplica(teamBirthGroups, [context.team_id, context.membership_revision, member.id, 1, true])
  const reading = useReplica(teamBirthGroups, member.agent_counts.agent_count ? [context.team_id, context.membership_revision, member.id, page, false] : null)
  const groups = valueOf(reading), archivedCount = valueOf(archived)?.owner_counts.agent_count
  const counts = groups?.owner_counts ?? member.agent_counts
  const change = (next: number) => { setPage(next); setExpanded(null) }
  const head = (name: string, groupCounts: AgentCounts) => <><strong title={name}>{name}</strong>
    <span>{t('agentCount', { number: display.format(groupCounts.agent_count) })}</span><AgentStatusBar counts={groupCounts} /></>
  const expandGroup = (key: string, name: string, groupCounts: AgentCounts, scope: BirthGroupScope) => {
    const open = key === expanded
    return <div key={key} className="gg-team-group-row">
      <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setExpanded(open ? null : key)}>
        <ChevronRight size={14} />{head(name, groupCounts)}
      </Button>
      {open && <GroupAgents memberId={member.id} group={scope} context={context} />}
    </div>
  }
  return <section className="gg-team-member-agents">
    <h4>{t('agents')}</h4>
    <p><strong>{display.format(counts.agent_count)}</strong> {t('agentsActiveUnit')}
      {archivedCount !== undefined && archivedCount > 0 && <span> · {t('agentsArchived', { number: display.format(archivedCount) })}</span>}</p>
    <AgentStatusBar counts={counts} legend />
    <RefreshFailed reading={archived} />
    {member.agent_counts.agent_count > 0 && <>
      <h5>{t('byGroup')}{groups && <span> {display.format(groups.total_count)}</span>}</h5>
      <RefreshFailed reading={reading} />
      {groups ? <div className="gg-team-group-list">
        {groups.rows.map(group => expandGroup(`group:${group.id}`, group.name, group.counts, { kind: 'group', id: group.id }))}
        {groups.restricted && <div className="gg-team-group-row">
          <div>{head(t('hiddenGroupCount', { count: groups.restricted.group_count }), groups.restricted.counts)}</div>
        </div>}
        {groups.private && expandGroup('private', t('privateAgents'), groups.private.counts, { kind: 'private' })}
        <RosterPager page={page} size={6} total={groups.total_count} onPage={change} compact />
      </div> : <TeamReadingState reading={reading} />}
    </>}
  </section>
}

function GroupAgents({ memberId, group, context }: { memberId: string; group: BirthGroupScope; context: CurrentTeamContext }) {
  const { t } = useTranslation('team')
  const reading = useReplica(teamBirthGroupAgents, [context.team_id, context.membership_revision, memberId, group]), data = valueOf(reading)
  return data ? <><RefreshFailed reading={reading} /><ul className="gg-team-group-agents">{data.rows.map(agent => <li key={agent.id}>
    <Avatar name={agent.name} avatarUrl={agent.avatar} seed={agent.id} isAgent size="sm" /><strong title={agent.name}>{agent.name}</strong>
    <span><i data-state={agent.bucket} />{t(agent.bucket)}</span>
  </li>)}</ul></> : <TeamReadingState reading={reading} />
}
