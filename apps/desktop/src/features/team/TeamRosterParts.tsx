/* eslint-disable react-refresh/only-export-components -- the roster's words and limits are shared by its desktop and phone rows. */
import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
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
import { TeamReadFailed, TeamReadingState } from './TeamPrimitives'
import { teamBirthGroups, teamMemberAgents } from './replicas'
import { teamRoleLabel } from './copy'
import { MemberDepartments, type DepartmentEditing } from './TeamDepartmentMembership'
import { TeamApiError } from '../../session/shared/team/errors'
import { readDepartmentDisplay } from '../../session/shared/team/departmentMemberships'
import type { ActiveSeat, AgentCounts, AgentPreview, BirthGroup, Department, DisclosedAgents, RosterSeat } from '../../session/shared/team/organization'
import type { CurrentTeamContext, TeamMemberUsage } from '../../session/shared/team/types'

/** How many people one cap change may name. */
export const CAP_LIMIT = 100

/** How many agents someone has in a line of words; only the rough size when they keep them private. */
export function usePhoneAgentWords() {
  const { t, i18n } = useTranslation('team')
  return (agents: DisclosedAgents) => typeof agents === 'string' ? t('agentSize', { size: t(`agentBucket_${agents}`) })
    : t('agentCount', { number: new Intl.NumberFormat(i18n.resolvedLanguage).format(agents.agent_count) })
}

/** Where an invitation or a disabled seat stands, and what there is to say about it. */
export function useSeatProgress() {
  const { t, i18n } = useTranslation('team')
  const time = new Intl.DateTimeFormat(i18n.resolvedLanguage, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
  return (row: Exclude<RosterSeat, ActiveSeat>) => ({
    state: t(row.state === 'provisioning' ? 'seatProvisioning' : row.state),
    detail: row.state === 'disabled' ? (row.handoff.availability === 'unavailable' ? t('handoffUnavailable') :
      row.handoff.recipient_name ? t(row.handoff.state === 'complete' ? 'handoffCompleteTo' : 'handoffPendingTo', { name: row.handoff.recipient_name }) :
        t(row.handoff.state === 'complete' ? 'handoffComplete' : 'handoffPending')) :
      row.invited_at ? t('invitedAt', { date: time.format(new Date(row.invited_at)) }) : undefined,
  })
}

export function RosterPager({ page, size, total, onPage, compact = false, unit = 'groups' }: {
  page: number; size: number; total?: number; onPage: (page: number) => void; compact?: boolean; unit?: 'groups' | 'agents' | 'people'
}) {
  const { t, i18n } = useTranslation('team')
  const [jump, setJump] = useState('')
  const pages = total === undefined ? 0 : Math.max(1, Math.ceil(total / size))
  const display = new Intl.NumberFormat(i18n.resolvedLanguage)
  // On the last phone page the back arrow already leads to the previous page. Keep the long range and total visible.
  const near = compact ? 0 : 1
  const pageKeys = pages <= (compact ? 4 : 7) ? Array.from({ length: pages }, (_, index) => index + 1)
    : [...new Set([1, ...[page - 1, page, page + 1, 2, pages - 1].filter(n => n > 1 && n < pages && (Math.abs(n - page) <= near || n === 2 && page <= 2 || !compact && n === pages - 1 && page >= pages - 1)).sort((a, b) => a - b), pages])]
  return <footer className="gg-team-pagination" data-compact={compact || undefined}>
    <span>{total === undefined || total === 0 || page > pages ? ' ' : t(!compact ? 'pageTotal' : unit === 'people' ? 'phonePageTotal' : unit === 'groups' ? 'groupPageTotal' : 'agentPageTotal', {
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
export function AgentStatusBar({ counts, legend = false }: { counts: AgentCounts; legend?: boolean | 'counts' }) {
  const { t, i18n } = useTranslation('team'), fmt = new Intl.NumberFormat(i18n.resolvedLanguage)
  if (!counts.agent_count) return null
  const percent = (value: number) => Math.round(value / counts.agent_count * 100)
  const label = (state: typeof STATES[number]) => t('statusCount', { state: t(state), number: fmt.format(counts[state]), percent: percent(counts[state]) })
  return <div className="gg-team-agent-meter">
    <svg className="gg-team-agent-segments" viewBox="0 0 1000 7" preserveAspectRatio="none" role="img" aria-label={STATES.map(label).join(t('listSeparator'))}>
      {STATES.map((state, index) => {
        const x = STATES.slice(0, index).reduce((n, name) => n + counts[name], 0) / counts.agent_count * 1000
        const width = counts[state] / counts.agent_count * 1000
        return width > 0 && <rect key={state} data-state={state} x={x} width={width} height={7}><title>{label(state)}</title></rect>
      })}
    </svg>
    {legend && <div className="gg-team-agent-legend">{STATES.map((state, index) => legend === 'counts'
      ? <Fragment key={state}>
          {index > 0 && <span aria-hidden="true"> · </span>}
          <span title={label(state)}>{t(state)} {fmt.format(counts[state])}</span>
        </Fragment>
      : <span key={state}><i data-state={state} />{label(state)}</span>)}</div>}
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

export function RosterMemberDrawer({ member, nodes, ownContext, usage, cap, editing, actions, close, refreshCaps }: {
  member: ActiveSeat; nodes: Department[]; ownContext: CurrentTeamContext; usage?: TeamMemberUsage; cap?: CapTarget
  editing?: DepartmentEditing; actions?: ReactNode; close: () => void; refreshCaps: () => Promise<void>
}) {
  const { t } = useTranslation('team')
  const drawerRef = useRef<HTMLElement>(null)
  useLayoutEffect(() => { drawerRef.current?.querySelector<HTMLButtonElement>('[data-testid=page-modal-close]')?.focus() }, [])
  const departments = readDepartmentDisplay(member, nodes) ?? []
  const path = departments.length > 1 ? departments.map(item => item.name).join(t('nameSeparator'))
    : departments.map(item => [...item.ancestors, item.name].join(' › ')).join('')
  return <aside ref={drawerRef} className="gg-team-drawer gg-team-roster-drawer" aria-label={member.name}>
    <header><Avatar name={member.name} avatarUrl={member.avatar} seed={member.identity_id} isAgent={false} size="lg" /><div>
      <h3>{member.name}</h3>{path && <span title={path}>{path}</span>}</div>{actions}<ModalClose label={t('close')} onClose={close} /></header>
    {ownContext.role !== 'member' && usage && <div className="gg-team-drawer-credit">
      <span>{t('monthCredits')}</span><div className="gg-team-drawer-cap-line"><strong>{formatCredits(usage.used_credits)}</strong>
        {cap && <><span aria-hidden="true">/</span><InlineCap key={member.id} target={cap} onSaved={refreshCaps} panel /></>}
      </div>{usage.cap_credits !== null && <progress value={creditUnits(usage.cap_credits) === 0n ? 1 : Math.min(1, Number(usage.used_credits) / Number(usage.cap_credits))}
        max={1} aria-label={t('memberUsage', { name: member.name })} />}
      {usage.cap_credits !== null && creditUnits(usage.used_credits) >= creditUnits(usage.cap_credits) && <span className="gg-team-drawer-cap-stop">{t('memberCapUsed')}</span>}
    </div>}
    <MemberDepartments member={member} nodes={nodes} editing={editing} />
    <div className="gg-team-value-row"><span>{t('memberRole')}</span><span>{teamRoleLabel(member.role, t)}</span></div>
    <div className="gg-team-value-row"><span>{t('guguNumberLabel')}</span><span>{member.gugu_number ?? t('guguNumberUnassigned')}</span></div>
    {ownContext.role !== 'member' && member.email && <div className="gg-team-value-row"><span>{t('memberEmail')}</span><span>{member.email}</span></div>}
    <MemberAgents member={member} context={ownContext} />
  </aside>
}

/** How many agents someone has: exact with their state, or the rough size they agreed to show. */
export function MemberAgentCount({ agents }: { agents: DisclosedAgents }) {
  const { t, i18n } = useTranslation('team')
  if (typeof agents === 'string') return <span className="gg-team-agent-rough">{t(`agentBucket_${agents}`)}</span>
  return <div className="gg-team-agent-cell"><b>{new Intl.NumberFormat(i18n.resolvedLanguage).format(agents.agent_count)}</b>
    {agents.agent_count ? <AgentStatusBar counts={agents} /> : <small>{t('noAgentsYet')}</small>}</div>
}

function MemberAgents({ member, context }: { member: ActiveSeat; context: CurrentTeamContext }) {
  const { t, i18n } = useTranslation('team'), display = new Intl.NumberFormat(i18n.resolvedLanguage)
  const { agents } = member, own = member.id === context.member_id
  const archived = useReplica(teamBirthGroups, own ? [context.team_id, context.membership_revision, member.id, 1, true] : null)
  const old = valueOf(archived)
  return <section className="gg-team-member-agents">
    <h4>{t('agents')}</h4>
    {typeof agents === 'string' ? <p><strong>{t(`agentBucket_${agents}`)}</strong> {t('agentsActive')}</p> : <>
      <p><strong>{display.format(agents.agent_count)}</strong> {t('agentsActiveUnit')}
        {old && old.agent_count > 0 && <span> · {t('agentsArchived', { number: display.format(old.agent_count) })}</span>}</p>
      <AgentStatusBar counts={agents} legend />
      <TeamReadFailed reading={archived} />
      {agents.agent_count > 0 && <AgentsByGroup member={member} own={own} context={context} />}
    </>}
  </section>
}

function AgentsByGroup({ member, own, context }: { member: ActiveSeat; own: boolean; context: CurrentTeamContext }) {
  const { t, i18n } = useTranslation('team'), display = new Intl.NumberFormat(i18n.resolvedLanguage)
  const [page, setPage] = useState(1), [expanded, setExpanded] = useState<string | null>(null)
  const reading = useReplica(teamBirthGroups, [context.team_id, context.membership_revision, member.id, page, false]), groups = valueOf(reading)
  // Someone may show their agents but not their groups: then there is no grouping to draw, only the agents themselves.
  if (reading.state === 'error' && reading.error instanceof TeamApiError && reading.error.code === 'workspace_member_unavailable') {
    return <AgentPage memberId={member.id} context={context} />
  }
  const change = (next: number) => { setPage(next); setExpanded(null) }
  return <>
    <h5>{t('byGroup')}{groups && <span> {t(own && groups.others.some(group => group.kind === 'private') ? 'groupCountPrivate' : 'groupCount', { number: display.format(groups.total_count) })}</span>}</h5>
    {groups ? <div className="gg-team-group-list"><RefreshFailed reading={reading} />{[...groups.rows, ...(page === 1 ? groups.others : [])].map(group => {
      const key = group.kind === 'group' ? group.id : group.kind
      const name = group.kind === 'group' ? group.name : group.kind === 'private' ? t('privateAgents') : t('hiddenGroupCount', { count: group.group_count })
      const open = key === expanded
      const head = <><strong title={name}>{name}</strong><span>{t('agentCount', { number: display.format(group.counts.agent_count) })}</span><AgentStatusBar counts={group.counts} /></>
      return <div key={key} className="gg-team-group-row">
        {group.kind === 'restricted' ? <div>{head}</div> : <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setExpanded(open ? null : key)}>
          <ChevronRight size={14} />{head}
        </Button>}
        {open && <GroupAgents memberId={member.id} group={group} context={context} />}
      </div>
    })}<RosterPager page={page} size={6} total={groups.total_count} onPage={change} compact /></div>
      : <TeamReadingState reading={reading} />}
  </>
}

function AgentRows({ agents }: { agents: AgentPreview[] }) {
  const { t } = useTranslation('team')
  return <ul className="gg-team-group-agents">{agents.map(agent => <li key={agent.id}>
    <Avatar name={agent.name} avatarUrl={agent.avatar} seed={agent.id} isAgent size="sm" /><strong title={agent.name}>{agent.name}</strong>
    <span><i data-state={agent.bucket} />{t(agent.bucket)}</span>
  </li>)}</ul>
}

function GroupAgents({ memberId, group, context }: { memberId: string; group: BirthGroup; context: CurrentTeamContext }) {
  const reading = useReplica(teamMemberAgents, [context.team_id, context.membership_revision, memberId, group, 1, 5]), data = valueOf(reading)
  return data ? <><RefreshFailed reading={reading} /><AgentRows agents={data.rows} /></> : <TeamReadingState reading={reading} />
}

function AgentPage({ memberId, context }: { memberId: string; context: CurrentTeamContext }) {
  const [page, setPage] = useState(1)
  const reading = useReplica(teamMemberAgents, [context.team_id, context.membership_revision, memberId, null, page, 6]), data = valueOf(reading)
  return data ? <div className="gg-team-group-list"><RefreshFailed reading={reading} /><AgentRows agents={data.rows} />
    {data.total_count > 6 && <RosterPager page={page} size={6} total={data.total_count} onPage={setPage} compact unit="agents" />}</div> : <TeamReadingState reading={reading} />
}
