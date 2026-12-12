import { useDeferredValue, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Avatar } from '@/components/Avatar'
import { Button } from '@/components/ui/Button'
import { SearchField } from '@/components/ui/SearchField'
import { ChevronLeft, ChevronRight, Network } from '@/lib/icons'
import { useReplica, useReplicas, valueOf } from '@/lib/replica'
import { TeamApiError } from '../../session/shared/team/errors'
import type { ActiveSeat, AgentCounts, BirthGroup, RosterQuery } from '../../session/shared/team/organization'
import { UNASSIGNED_KEY } from '../../session/shared/team/organizationTree'
import type { SkyBranch } from '../../session/shared/team/organizationSky'
import type { CurrentTeamContext } from '../../session/shared/team/types'
import { teamBirthGroups, teamMemberAgents, teamRosterPage } from './replicas'
import { seatTarget, type SeatTarget } from './seatLookup'
import { AgentStatusBar } from './TeamRosterParts'
import { TeamReadFailed, TeamReadingState } from './TeamPrimitives'
import { useBranchSize, usePersonAgents } from './TeamOrganizationCards'

type MemberProps = { context: CurrentTeamContext; seat: ActiveSeat }
type GroupProps = { group: BirthGroup | null; openGroup: (group: BirthGroup) => void }
type DepartmentProps = { context: CurrentTeamContext; branch: SkyBranch; openPerson: (target: SeatTarget) => void; openDepartment: (key: string) => void; close: () => void }

/** Each line ends at the actual row, including when a translated title wraps or a list scrolls. */
function DetailFrame({ name, caption, seat, group, children }: { name: string; caption: ReactNode; seat?: ActiveSeat; group?: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null), panel = useRef<HTMLElement>(null)
  const [lines, setLines] = useState<string[]>([])
  useLayoutEffect(() => {
    const stage = box.current!, card = panel.current!
    const draw = () => {
      const rect = stage.getBoundingClientRect(), target = card.getBoundingClientRect()
      const x = rect.width * .13, y = rect.height / 2, end = target.left - rect.left + 16
      const paths = [...card.querySelectorAll('[data-port]')].flatMap(row => {
        const r = row.getBoundingClientRect(), mid = r.top + r.height / 2
        if (mid < target.top || mid > target.bottom) return []
        return [`M${x} ${y} C${x + 80} ${y} ${end - 72} ${mid - rect.top} ${end} ${mid - rect.top}`]
      })
      setLines(previous => previous.join() === paths.join() ? previous : paths)
    }
    const observer = new ResizeObserver(draw), changes = new MutationObserver(draw)
    observer.observe(stage); observer.observe(card); changes.observe(card, { subtree: true, childList: true })
    card.addEventListener('scroll', draw); draw()
    return () => { observer.disconnect(); changes.disconnect(); card.removeEventListener('scroll', draw) }
  }, [])
  return <div ref={box} className="gg-team-sky-detail">
    <svg aria-hidden="true">{lines.map(path => <path key={path} d={path} className="gg-team-sky-edge" />)}</svg>
    <div className="gg-team-sky-hub">
      {seat ? <Avatar name={seat.name} avatarUrl={seat.avatar} seed={seat.identity_id} isAgent={false} size={42} /> : <i />}
      <strong title={name}>{name}</strong>{caption}
    </div>
    <aside ref={panel} className="gg-team-sky-card" data-group={group} aria-label={name} onClick={event => event.stopPropagation()}>{children}</aside>
  </div>
}

function useList() {
  const [query, setQuery] = useState(''), [page, setPage] = useState(1)
  const search = useDeferredValue(query.trim().normalize())
  return { page, setPage, search, field: (placeholder: string) => <SearchField value={query} maxLength={254} placeholder={placeholder}
    onChange={event => { setQuery(event.target.value); setPage(1) }} /> }
}

function Pages({ page, size, total, more, estimate, change, unit, departments = 0 }: {
  page: number; size: number; total: number; more: boolean; estimate?: boolean; change: (page: number) => void
  unit: 'people' | 'groups' | 'agents' | 'hits'; departments?: number
}) {
  const { t } = useTranslation('team')
  const summary = { people: 'pageTotal', groups: 'groupPageTotal', agents: 'agentPageTotal', hits: 'skyHits' } as const
  return <footer>{!total ? t('noResults') : estimate ? t('skyEstimatedHits', { page, count: total })
    : t(departments ? 'skyDirectory' : summary[unit], { start: (page - 1) * size + 1, end: Math.min(page * size, total), count: total, departments, people: total - departments })}
    <Button variant="ghost" size="sm" aria-label={t('pagePrevious')} disabled={page === 1} onClick={() => change(page - 1)}><ChevronLeft /></Button>
    {!estimate && <span>{page} / {Math.max(1, Math.ceil(total / size))}</span>}
    <Button variant="ghost" size="sm" aria-label={t('pageNext')} disabled={!more} onClick={() => change(page + 1)}><ChevronRight /></Button>
  </footer>
}

function Meter({ counts }: { counts: AgentCounts }) {
  const size = useBranchSize()
  return <><AgentStatusBar counts={counts} /><small>{size.agents(counts.agent_count)}</small></>
}

/** Subdepartments precede members. At most two adjacent member pages straddle the offset. */
export function SkyDepartmentList({ context, branch, openPerson, openDepartment, close }: DepartmentProps) {
  const { t } = useTranslation('team'), list = useList(), size = useBranchSize(), number = 10
  const departments = branch.children.filter(child => child.name.normalize().toLowerCase().includes(list.search.toLowerCase()))
  const start = (list.page - 1) * number, shown = departments.slice(start, start + number)
  const offset = Math.max(0, start - departments.length), first = Math.floor(offset / number) + 1, skip = offset % number
  const filter = { ...(branch.key === UNASSIGNED_KEY ? { include_unassigned: true } : { unit_ids: [branch.key] }), ...(list.search ? { query: list.search } : {}) }
  const query = (page: number): RosterQuery => ({ tab: 'active', filter, page, pageSize: number, viewer: context.role })
  const reads = useReplicas(teamRosterPage, (skip && !shown.length ? [first, first + 1] : [first]).map(page =>
    [context.team_id, context.membership_revision, query(page)]))
  const data = valueOf(reads[0]), total = departments.length + (data?.total_count ?? 0)
  const members = reads.flatMap(reading => valueOf(reading)?.rows ?? []).slice(skip, skip + number - shown.length)
  const pending = reads.find(reading => reading.state !== 'value')
  return <DetailFrame name={branch.name} caption={<>{branch.leader && <span>{t('departmentLeader', { name: branch.leader })}</span>}
    <span>{size.both(branch.counts)}</span><small>{t('organizationVisible')}</small></>}>
    <header><Network /><strong>{branch.name}</strong><Button variant="ghost" size="sm" onClick={close}>{t('skyCollapse')}</Button></header>
    {list.field(t('skySearchNames'))}
    {shown.map(child => <Button key={child.key} data-port="" variant="ghost" onClick={() => openDepartment(child.key)}>
      <i /><strong>{child.name}</strong><Meter counts={child.counts.agents} /></Button>)}
    {members.map(seat => seat.state === 'active' && <Button key={seat.id} data-port="" variant="ghost" onClick={() => openPerson(seatTarget(seat))}>
      <Avatar name={seat.name} avatarUrl={seat.avatar} seed={seat.identity_id} isAgent={false} size={20} />
      <strong>{seat.name}</strong>{typeof seat.agents === 'string' ? <small>{t(`agentBucket_${seat.agents}`)}</small> : <Meter counts={seat.agents} />}</Button>)}
    {pending ? <TeamReadingState reading={pending} /> : reads.map((reading, index) => <TeamReadFailed key={index} reading={reading} />)}
    {data && <Pages unit="people" departments={departments.length} page={list.page} size={number} total={total} more={list.page * number < total} change={list.setPage} />}
  </DetailFrame>
}

function GroupRow({ context, seat, group, openGroup, compact }: MemberProps & { group: BirthGroup; openGroup: GroupProps['openGroup']; compact: boolean }) {
  const { t } = useTranslation('team')
  const first = useReplica(teamMemberAgents, !compact && group.kind !== 'restricted' && group.counts.working
    ? [context.team_id, context.membership_revision, seat.id, group, 1, 1] : null)
  const agent = valueOf(first)?.rows[0]
  const name = group.kind === 'group' ? group.name : group.kind === 'private' ? t('privateAgents') : t('hiddenGroupCount', { count: group.group_count })
  const tone = group.counts.working ? 'working' : group.counts.waiting ? 'waiting' : 'idle'
  return <><Button data-port={tone} variant="ghost" data-card={!compact || undefined} disabled={group.kind === 'restricted'} onClick={() => openGroup(group)}>
    <strong title={name}>{name}</strong><Meter counts={group.counts} />
    {agent && <span>{agent.name} · {t(agent.bucket)}</span>}
  </Button>{first.state === 'error' && <TeamReadFailed reading={first} />}</>
}

function Groups({ context, seat, openGroup }: MemberProps & Pick<GroupProps, 'openGroup'>) {
  const { t } = useTranslation('team'), list = useList(), [expanded, expand] = useState(false)
  const options = expanded ? { query: list.search, size: 10 } : undefined
  const reading = useReplica(teamBirthGroups, [context.team_id, context.membership_revision, seat.id, expanded ? list.page : 1, false, options])
  if (reading.state === 'error' && reading.error instanceof TeamApiError && reading.error.code === 'workspace_member_unavailable') {
    return <GroupAgents context={context} seat={seat} group={null} />
  }
  const groups = valueOf(reading)
  const heading = <>
    <header><Network /><strong>{t(expanded ? 'skyGroups' : 'skyPerson', { name: seat.name })}</strong>
      {expanded ? <Button variant="ghost" size="sm" onClick={() => expand(false)}>{t('skyCollapse')}</Button>
        : groups && <small>{t('agentsActive')} {groups.agent_count}</small>}</header>
    {expanded && list.field(t('skySearchGroups'))}
  </>
  if (!groups) return <>{heading}<TeamReadingState reading={reading} /></>
  const rest = !expanded && groups.total_count + groups.others.length > 6 ? Math.max(0, groups.total_count - 5) : 0
  const items = [...groups.rows.slice(0, rest ? 5 : undefined), ...(groups.page === 1 ? groups.others : [])]
  if (!items.length && !expanded) return <GroupAgents context={context} seat={seat} group={null} />
  return <>
    {heading}
    <TeamReadFailed reading={reading} />
    {items.map(group => <GroupRow key={group.kind === 'group' ? group.id : group.kind} group={group} seat={seat}
      context={context} openGroup={openGroup} compact={expanded} />)}
    {rest > 0 && <Button variant="ghost" data-port="" data-card="" onClick={() => expand(true)}>{t('skyMoreGroups', { count: rest })}<ChevronRight /></Button>}
    {expanded && <Pages unit="groups" page={list.page} size={groups.page_size} total={groups.total_count} more={groups.has_next} change={list.setPage} />}
  </>
}

function GroupAgents({ context, seat, group }: MemberProps & Pick<GroupProps, 'group'>) {
  const { t } = useTranslation('team'), list = useList(), size = 7, agents = usePersonAgents()
  const args = [context.team_id, context.membership_revision, seat.id, group] as const
  const reading = useReplica(teamMemberAgents, [...args, list.page, size, list.search])
  const data = valueOf(reading)
  const first = useReplica(teamMemberAgents, list.page > 1 || list.search ? [...args, 1, size, ''] : null)
  // A search reports matches. The unfiltered page supplies the group total and all three status counts together.
  const counts = (list.search ? valueOf(first) : data)?.counts
  const working = (list.page === 1 && !list.search ? data : valueOf(first))?.rows.filter(agent => agent.bucket === 'working').slice(0, 3)
  const name = group?.kind === 'group' ? group.name : t('privateAgents')
  const content = <>
    <header><Network /><strong>{group ? t('skyGroup', { name: seat.name, group: name }) : t('skyPerson', { name: seat.name })}</strong></header>
    {counts && <AgentStatusBar counts={counts} legend="counts" />}
    {working?.map(agent => <div key={agent.id} data-port={agent.bucket} data-card=""><strong>{agent.name}</strong><small>{t(agent.bucket)}</small></div>)}
    <TeamReadFailed reading={first} />
    {counts && <strong>{t('skyAllAgents', { count: counts.agent_count })}</strong>}
    {list.field(t('skySearchAgents'))}
    {!data ? <TeamReadingState reading={reading} /> : <>
      <TeamReadFailed reading={reading} />
      {data.rows.map(agent => <div className="gg-team-sky-agent" key={agent.id} data-tone={agent.bucket}>
        <i /><span>{agent.name}</span><small>{t(agent.bucket)}</small></div>)}
      <Pages unit={list.search ? 'hits' : 'agents'} page={list.page} size={size} total={data.total_count} more={data.has_next} estimate={data.total_is_estimate} change={list.setPage} /></>}
  </>
  return group ? <DetailFrame group name={name} seat={seat} caption={counts && <span>{agents(counts)}</span>}>{content}</DetailFrame> : content
}

export function SkyPerson({ context, seat, group, openGroup }: MemberProps & GroupProps) {
  const agents = usePersonAgents()
  if (group && typeof seat.agents !== 'string') return <GroupAgents context={context} seat={seat} group={group} />
  return <DetailFrame name={seat.name} seat={seat} caption={<span>{agents(seat.agents)}</span>}>
    {typeof seat.agents === 'string' || !seat.agents.agent_count ? <strong>{agents(seat.agents)}</strong>
      : <Groups context={context} seat={seat} openGroup={openGroup} />}
  </DetailFrame>
}
