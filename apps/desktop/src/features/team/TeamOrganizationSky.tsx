import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { useTranslation } from 'react-i18next'
import { stopAnimationsOffscreen } from '@gugu/session-shared/animation-visibility'
import { Avatar } from '@/components/Avatar'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { useReplica, useReplicas, valueOf } from '@/lib/replica'
import { DEPARTMENT_CARDS, directPeople, ROOT_KEY, UNASSIGNED_KEY, type DirectPeople } from '../../session/shared/team/organizationTree'
import { skyBranches, skyDepartment, skyOverview, skyRows, type SkyBranch, type SkyDepartment, type SkySector, type SkySize, type SkyStar, type SkyWord } from '../../session/shared/team/organizationSky'
import type { ActiveSeat, AgentPreview, BirthGroup, RosterQuery } from '../../session/shared/team/organization'
import { teamMemberAgents, teamRosterPage } from './replicas'
import { seatTarget, useSeat, type SeatTarget } from './seatLookup'
import { SkyDepartmentList, SkyPerson } from './TeamSkyDetails'
import { TeamReadFailed, TeamReadingState } from './TeamPrimitives'
import { OrganizationLegend, useBranchSize, usePersonAgents, type OrganizationViewProps } from './TeamOrganizationCards'
import './team-sky.css'

const AGENTS_READ = 6, TONES = ['star', 'working', 'waiting', 'idle'] as const
const vars = (values: Record<string, string | number>) => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, typeof value === 'number' ? `${Math.round(value * 10) / 10}px` : value])) as CSSProperties

function find(branches: SkyBranch[], key: string): SkyBranch[] {
  for (const branch of branches) {
    if (branch.key === key) return [branch]
    const below = find(branch.children, key)
    if (below.length) return [branch, ...below]
  }
  return []
}

/** Distant specks that twinkle in place, and nearer ones that spread as the view goes deeper. */
const SkyDust = memo(function SkyDust({ width, height, depth }: { width: number; height: number; depth: number }) {
  const specks = useMemo(() => {
    let seed = 20261201
    const next = () => (seed = seed * 16807 % 2147483647) / 2147483647
    return { far: Array.from({ length: 170 }, () => ({ x: next(), y: next(), r: .3 + next() * .6, o: .18 + next() * .4, twinkle: next() < .3, late: next() * 4 })),
      near: Array.from({ length: 110 }, () => ({ angle: next() * Math.PI * 2, at: next(), r: .5 + next(), o: .35 + next() * .6 })) }
  }, [])
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => stopAnimationsOffscreen(host.current!), [])
  return <div ref={host} className="gg-team-sky-dust"><svg aria-hidden="true">
    {specks.far.map((speck, index) => <circle key={index} cx={speck.x * width} cy={speck.y * height} r={speck.r} opacity={speck.o} data-twinkle={speck.twinkle || undefined} style={vars({ '--late': `-${speck.late}s` })} />)}
    {specks.near.map((speck, index) => {
      const at = (speck.at + depth * .42) % 1, away = Math.hypot(width, height) * .08 * Math.pow(1 / .16, at)
      return <circle key={`near-${index}`} className="gg-team-sky-near" r={speck.r * (.6 + at * .9)} opacity={speck.o * Math.min(1, at * 5) * Math.min(1, (1 - at) * 5)}
        style={vars({ '--x': width / 2 + Math.cos(speck.angle) * away, '--y': height / 2 + Math.sin(speck.angle) * away })} />
    })}
  </svg></div>
})

/** One set of stars for every view: the same star flies from its old place to its new one. */
function SkyStars({ stars, size, deep }: { stars: SkyStar[]; size: SkySize; deep: boolean }) {
  const id = useId(), places = new Map(stars.map(star => [star.key, star])), flies = (star: SkyStar) => {
    const from = star.from ? places.get(star.from) : undefined
    return vars({ '--x': star.x, '--y': star.y, '--r': star.r, '--from-x': from?.x ?? size.width / 2 + (star.x - size.width / 2) * (deep ? .4 : 1.6), '--from-y': from?.y ?? size.height / 2 + (star.y - size.height / 2) * (deep ? .4 : 1.6) })
  }
  return <><svg className="gg-team-sky-stars" aria-hidden="true">
    <defs>{TONES.map(tone => <radialGradient key={tone} id={`${id}${tone}`} data-tone={tone}><stop offset="0" /><stop offset=".3" /><stop offset="1" /></radialGradient>)}</defs>
    {stars.filter(star => !star.seat).map(star => <g key={star.key} className="gg-team-sky-star" data-tone={star.tone} style={flies(star)}>
      {star.tone !== 'more' && <circle className="gg-team-sky-glow" fill={`url(#${id}${star.tone})`} opacity={star.tone === 'star' ? star.glow : undefined} />}
      <circle className="gg-team-sky-core" fillOpacity={star.tone === 'star' ? .45 + .55 * star.glow : undefined} />
    </g>)}
  </svg>
  {stars.map(star => star.seat && <span key={star.key} className="gg-team-sky-star gg-team-sky-person" aria-hidden="true" style={flies(star)}>
    <Avatar name={star.seat.name} avatarUrl={star.seat.avatar} seed={star.seat.identity_id} isAgent={false} size={Math.round(star.r * 2)} /></span>)}</>
}

const placed = (word: SkyWord) => vars({ '--x': word.x, '--y': word.y, '--width': word.width })

/** One direction of the overview. It draws itself again only when it is pointed at. */
const Sector = memo(function Sector({ sector, hot, onHot, onOpen }: { sector: SkySector; hot: boolean; onHot: (key: string | null) => void; onOpen: (key: string) => void }) {
  return <g className="gg-team-sky-sector" data-hot={hot || undefined} onPointerEnter={() => onHot(sector.branch.key)} onPointerLeave={() => onHot(null)} onClick={event => { event.stopPropagation(); onOpen(sector.branch.key) }}>
    {sector.trails.map(({ from, to }) => <line key={to.key} x1={from.x} y1={from.y} x2={to.x} y2={to.y} />)}
    {sector.dots.map((dot, index) => <g key={index} className="gg-team-sky-crowd"><line x1={dot.from.x} y1={dot.from.y} x2={dot.x} y2={dot.y} /><circle cx={dot.x} cy={dot.y} /></g>)}
    <path d={sector.area}><title>{sector.branch.name}</title></path>
  </g>
})

function Overview({ sky, context, tree, phone, onOpen }: { sky: ReturnType<typeof skyOverview>; phone: boolean; onOpen: (key: string) => void } & Pick<OrganizationViewProps, 'context' | 'tree'>) {
  const { t } = useTranslation('team'), size = useBranchSize(), [hot, setHot] = useState<string | null>(null)
  return <>
    <svg className="gg-team-sky-lines" aria-hidden="true">{sky.sectors.map(sector => <Sector key={sector.branch.key} sector={sector} hot={hot === sector.branch.key} onHot={setHot} onOpen={onOpen} />)}</svg>
    <div className="gg-team-sky-center" style={vars({ '--x': sky.center.x, '--y': sky.center.y })} aria-label={context.team_name}>
      <span>{t('departmentPeople', { count: tree.total.member_count })}</span><span>{t('organizationInUse', { agents: size.agents(tree.total.agents.agent_count) })}</span><small>{t('organizationVisible')}</small>
    </div>
    {sky.sectors.map(({ branch, word }) => word && <ButtonPrimitive key={branch.key} className="gg-team-sky-word" data-anchor={word.anchor} data-hot={hot === branch.key || undefined} style={placed(word)}
      onPointerEnter={() => setHot(branch.key)} onPointerLeave={() => setHot(null)} onClick={event => { event.stopPropagation(); onOpen(branch.key) }}>
      <strong>{branch.name}</strong><span>{phone ? t('departmentPeople', { count: branch.counts.member_count }) : size.both(branch.counts)}</span>
    </ButtonPrimitive>)}
  </>
}

function DepartmentScene({ branch, scene, phone, loading, onOpen, openPerson, openMore }: {
  branch: SkyBranch; scene: SkyDepartment; phone: boolean; loading: boolean; onOpen: (key: string) => void
} & Pick<OrganizationViewProps, 'openPerson' | 'openMore'>) {
  const { t, i18n } = useTranslation('team'), size = useBranchSize(), agentsOf = usePersonAgents(), flow = useRef<HTMLDivElement>(null), { focus, children, more, edges } = scene
  const number = (value: number) => new Intl.NumberFormat(i18n.resolvedLanguage).format(value)
  const words = (counts: SkyBranch['counts']) => phone ? t('departmentPeople', { count: counts.member_count }) : size.both(counts)
  const left = (rest: { count: number; departments: number }) => !rest.departments ? t('organizationMore', { count: rest.count })
    : t(rest.count ? 'organizationMoreBoth' : 'organizationMoreDepartments', { count: rest.departments, people: rest.count })
  const press = (act: () => void) => (event: React.MouseEvent) => { event.stopPropagation(); act() }
  const seatAct = (seat: ActiveSeat) => () => openPerson(seatTarget(seat))
  useEffect(() => stopAnimationsOffscreen(flow.current!), [])
  return <>
    <svg className="gg-team-sky-lines" aria-hidden="true">{edges.map(edge => <path key={edge.key} className="gg-team-sky-edge" d={edge.path} data-small={edge.small || undefined} data-dashed={edge.dashed || undefined} />)}</svg>
    <div ref={flow} className="gg-team-sky-flow"><svg aria-hidden="true">{edges.filter(edge => !edge.dashed).map((edge, index) =>
      <circle key={edge.key} r={edge.small ? 1.4 : 1.9} style={vars({ '--along': `path("${edge.path}")`, '--late': `-${index * 37 % 30 / 10}s` })} />)}</svg></div>
    <div className="gg-team-sky-focus" style={vars({ '--x': focus.x, '--y': focus.y + focus.r * 1.25 + 14 })}><strong title={branch.name}>{branch.name}</strong>
      {branch.leader && <span>{t('departmentLeader', { name: branch.leader })}</span>}<span>{words(branch.counts)}</span><small>{t('organizationVisible')}</small></div>
    {children.map(child => <div key={child.key} className="gg-team-sky-row">
      <ButtonPrimitive className="gg-team-sky-word" data-anchor="middle" style={vars({ '--x': child.star.x, '--y': child.y + Math.max(child.star.r * 1.25, 13) + 14, '--width': phone ? 92 : 170 })}
        onClick={press(child.kind === 'department' ? () => onOpen(child.branch.key) : seatAct(child.seat))}>
        <strong>{child.kind === 'department' ? child.branch.name : child.seat.name}</strong><span>{child.kind === 'department' ? words(child.branch.counts) : agentsOf(child.seat.agents)}</span>
      </ButtonPrimitive>
      {child.preview.map(item => item.kind === 'agent'
        ? <span key={item.star.key} className="gg-team-sky-item" style={placed(item.word)}><b title={item.agent.name}>{item.agent.name}</b><i>{t(item.agent.bucket)}</i></span>
        : <ButtonPrimitive key={item.star.key} className="gg-team-sky-item" style={placed(item.word)} onClick={press(item.kind === 'department' ? () => onOpen(item.branch.key) : seatAct(item.seat))}>
          <b>{item.kind === 'department' ? item.branch.name : item.seat.name}</b>
          <i>{item.kind === 'department' ? t('departmentPeople', { count: item.branch.counts.member_count }) : typeof item.seat.agents === 'string' ? t(`agentBucket_${item.seat.agents}`) : number(item.seat.agents.agent_count)}</i></ButtonPrimitive>)}
      {child.rest && <span className="gg-team-sky-item" data-rest="" style={vars({ '--x': child.rest.x, '--y': child.rest.y, '--width': child.rest.width })}>
        {child.kind === 'department' ? left(child.rest) : t('organizationMoreAgents', { number: number(child.rest.count) })}</span>}
    </div>)}
    {more && <ButtonPrimitive className="gg-team-sky-word" data-anchor="start" data-single="" style={placed(more.word)} onClick={press(() => openMore(branch.key === UNASSIGNED_KEY ? null : branch.key))}>
      <strong>{left(more)}</strong></ButtonPrimitive>}
    {loading && <span className="gg-team-sky-loading" style={vars({ '--x': children[0]?.star.x ?? focus.x + 180, '--y': focus.y })}><LoadingIndicator size="inline" ariaLabel={t('loading')} /></span>}
  </>
}

/** What a department view reads: who is directly in it, in the departments beside it, and what those people's agents are doing. */
function useDepartmentReads({ context }: Pick<OrganizationViewProps, 'context'>, branch: SkyBranch | undefined) {
  const query = (key: string): RosterQuery => ({ tab: 'active', filter: key === UNASSIGNED_KEY ? { include_unassigned: true } : { unit_ids: [key] }, directOnly: true, page: 1, pageSize: DEPARTMENT_CARDS, viewer: context.role })
  const own = useReplica(teamRosterPage, branch?.direct ? [context.team_id, context.membership_revision, query(branch.key)] : null)
  const page = (reading: typeof own): DirectPeople | undefined => {
    const value = valueOf(reading)
    return value && directPeople(value)
  }
  const direct = branch?.direct ? page(own) : { rows: [], total: 0, agents: 0 }
  const shown = branch ? skyRows(branch, direct?.total ?? branch.direct) : { departments: [], room: 0 }
  const inside = shown.departments.filter(child => child.direct)
  const beside = useReplicas(teamRosterPage, inside.map(child => [context.team_id, context.membership_revision, query(child.key)]))
  const seats = direct?.rows.slice(0, shown.room).filter(seat => typeof seat.agents !== 'string' && seat.agents.agent_count) ?? []
  const working = useReplicas(teamMemberAgents, seats.map(seat => [context.team_id, context.membership_revision, seat.id, null, 1, AGENTS_READ]))
  const people = new Map<string, DirectPeople>(), agents = new Map<string, { rows: AgentPreview[]; total: number }>()
  beside.forEach((reading, index) => { const value = page(reading); if (value) people.set(inside[index].key, value) })
  working.forEach((reading, index) => { const value = valueOf(reading); if (value) agents.set(seats[index].id, { rows: value.rows, total: value.total_count }) })
  return { direct, people, agents, loading: Boolean(branch?.direct) && !direct && own.state !== 'error', failed: [own, ...beside, ...working].find(reading => reading.state === 'error') }
}

type SkyProps = Pick<OrganizationViewProps, 'context' | 'tree' | 'openPerson' | 'openMore'> & {
  search: ReactNode; phone: boolean; focus: string; setFocus: (key: string) => void; target: SeatTarget | null; closePerson: () => void
}

function useSkyNavigation({ context, target, phone, setFocus, closePerson }: SkyProps, path: SkyBranch[]) {
  const { t } = useTranslation('team'), branch = path.at(-1)
  const [listKey, setListKey] = useState<string | null>(null)
  const [selected, setSelected] = useState<{ target: SeatTarget; group: BirthGroup } | null>(null)
  const { seat, reading } = useSeat(context, target)
  const group = selected && target === selected.target && seat && typeof seat.agents !== 'string' ? selected.group : null
  const list = !phone && branch && listKey === branch.key ? branch : null
  const navigate = (key: string) => { setListKey(null); setSelected(null); setFocus(key) }
  const back = () => {
    if (group) setSelected(null)
    else if (target) closePerson()
    else if (list) setListKey(null)
    else if (branch) navigate(branch.parent)
  }
  const crumbs: { key: string; name: string; go?: () => void }[] = [{ key: ROOT_KEY, name: t('organizationWhole') }, ...path]
    .map(({ key, name }) => ({ key, name, go: () => navigate(key) }))
  if (target) crumbs.push({ key: 'person:' + target.id, name: seat?.name ?? target.query, go: () => setSelected(null) })
  if (group) crumbs.push({ key: 'group', name: group.kind === 'group' ? group.name : t('privateAgents') })
  return { group, list, seat, reading, crumbs, navigate, back, setListKey, setSelected }
}

function StarMap({ context, tree, openPerson, openMore, branches, branch, size, navigate }: Pick<SkyProps, 'context' | 'tree' | 'openPerson' | 'openMore'>
  & { branches: SkyBranch[]; branch?: SkyBranch; size: SkySize; navigate: (key: string) => void }) {
  const reads = useDepartmentReads({ context }, branch)
  const overview = useMemo(() => skyOverview(branches, size), [branches, size])
  const scene = branch && skyDepartment(branch, size, reads.direct, reads.people, reads.agents)
  return <>
    {reads.failed && <TeamReadFailed reading={reads.failed} />}
    <div key={branch?.key ?? ROOT_KEY} className="gg-team-sky-scene">{scene && branch
      ? <DepartmentScene branch={branch} scene={scene} phone={size.phone} loading={reads.loading} onOpen={navigate} openPerson={openPerson} openMore={openMore} />
      : <Overview sky={overview} context={context} tree={tree} phone={size.phone} onOpen={navigate} />}</div>
    <SkyStars stars={scene?.stars ?? overview.stars} size={size} deep={Boolean(scene)} />
  </>
}

/** The organization as a sky. Pressing a star goes into it; pressing the empty sky goes back up. */
export function TeamOrganizationSky(props: SkyProps) {
  const { context, tree, search, phone, focus, openPerson, openMore, target } = props
  const { t } = useTranslation('team'), stage = useRef<HTMLDivElement>(null), [box, setBox] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const measure = () => setBox({ width: stage.current!.clientWidth, height: stage.current!.clientHeight }), observer = new ResizeObserver(measure)
    measure(); observer.observe(stage.current!)
    return () => observer.disconnect()
  }, [])
  const unassigned = t('unassignedDepartment'), branches = useMemo(() => skyBranches(tree, unassigned), [tree, unassigned])
  // A department someone else has just deleted is no longer there to look at.
  const path = useMemo(() => find(branches, focus), [branches, focus]), branch = path.at(-1)
  const { group, list, seat, reading, crumbs, navigate, back, setListKey, setSelected } = useSkyNavigation(props, path)
  const size = useMemo(() => ({ ...box, phone }), [box, phone])
  return <>
    <div className="gg-team-sky-bar">{search}{!phone && crumbs.length > 1 && <nav aria-label={t('organizationChart')}>{crumbs.map((crumb, index) =>
      <ButtonPrimitive key={crumb.key} aria-current={index === crumbs.length - 1 ? 'page' : undefined} onClick={crumb.go}>{crumb.name}</ButtonPrimitive>)}</nav>}</div>
    <div ref={stage} className="gg-team-sky" data-testid="team-sky" data-phone={phone || undefined} data-focus={branch?.key ?? ROOT_KEY} onClick={back}>
      {box.width > 0 && <>
        <SkyDust {...box} depth={crumbs.length - 1} />
        {target ? seat ? <SkyPerson key={seat.id} context={context} seat={seat} group={group} openGroup={next => setSelected({ target, group: next })} />
          : <TeamReadingState reading={reading} />
          : list ? <SkyDepartmentList key={list.key} context={context} branch={list} openPerson={openPerson} openDepartment={navigate} close={back} />
          : <StarMap context={context} tree={tree} size={size} branch={branch} branches={branches} navigate={navigate}
            openPerson={openPerson} openMore={phone ? openMore : () => setListKey(focus)} />}
      </>}
      <OrganizationLegend />
    </div>
  </>
}
