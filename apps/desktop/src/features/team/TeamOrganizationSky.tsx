import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { useTranslation } from 'react-i18next'
import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { useReplica, useReplicas, valueOf } from '@/lib/replica'
import { DEPARTMENT_CARDS, directPeople, ROOT_KEY, UNASSIGNED_KEY, type DirectPeople } from '../../session/shared/team/organizationTree'
import { skyBranches, skyDepartment, skyOverview, skyRows, type SkyBranch, type SkyDepartment, type SkySize, type SkyWord } from '../../session/shared/team/organizationSky'
import type { ActiveSeat, AgentPreview, BirthGroup, RosterQuery } from '../../session/shared/team/organization'
import { teamBirthGroups, teamMemberAgents, teamRosterPage } from './replicas'
import { seatTarget, useSeat, type SeatTarget } from './seatLookup'
import { SkyDepartmentList, SkyPerson } from './TeamSkyDetails'
import { birthGroupLabel, privateGroupList } from './copy'
import { SkyDust, SkyStars, SkyTrails, SkyFlow } from './TeamSkyDrawing'
import { TeamReadFailed, TeamReadingState } from './TeamPrimitives'
import { OrganizationLegend, useBranchSize, usePersonAgents, type OrganizationViewProps } from './TeamOrganizationCards'
import { usePhoneAgentWords } from './TeamRosterParts'
import { useSkyFlight } from './useSkyFlight'
import './team-sky.css'

const AGENTS_READ = 6
const vars = (values: Record<string, string | number>) => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, typeof value === 'number' ? `${Math.round(value * 10) / 10}px` : value])) as CSSProperties

function find(branches: SkyBranch[], key: string): SkyBranch[] {
  for (const branch of branches) {
    if (branch.key === key) return [branch]
    const below = find(branch.children, key)
    if (below.length) return [branch, ...below]
  }
  return []
}

const placed = (word: SkyWord) => vars({ '--x': word.x, '--y': word.y, '--width': word.width })

function Overview({ sky, context, tree, phone, onOpen }: { sky: ReturnType<typeof skyOverview>; phone: boolean; onOpen: (key: string) => void } & Pick<OrganizationViewProps, 'context' | 'tree'>) {
  const { t } = useTranslation('team'), size = useBranchSize(), [hot, setHot] = useState<string | null>(null)
  return <>
    <SkyTrails sky={sky} hot={hot} onHot={setHot} onOpen={onOpen} />
    <div className="gg-team-sky-center" style={vars({ '--x': sky.center.x, '--y': sky.center.y })} aria-label={context.team_name}>
      <span>{t('departmentPeople', { count: tree.total.member_count })}</span><span>{t('organizationInUse', { agents: size.agents(tree.total.agents.agent_count) })}</span><small>{t('organizationVisible')}</small>
    </div>
    {sky.sectors.map(({ branch, word }) => word && <ButtonPrimitive key={branch.key} className="gg-team-sky-word" data-anchor={word.anchor} data-hot={hot === branch.key || undefined} style={placed(word)}
      onPointerEnter={() => setHot(branch.key)} onPointerLeave={() => setHot(null)} onClick={event => { event.stopPropagation(); onOpen(branch.key) }}>
      <strong>{branch.name}</strong><span>{phone ? t('departmentPeople', { count: branch.counts.member_count }) : size.both(branch.counts)}</span>
    </ButtonPrimitive>)}
  </>
}

type OpenGroup = { openGroup: (seat: ActiveSeat, group: BirthGroup) => void }
function DepartmentScene({ branch, scene, phone, loading, onOpen, openPerson, openGroup, openMore }: {
  branch: SkyBranch; scene: SkyDepartment; phone: boolean; loading: boolean; onOpen: (key: string) => void
} & OpenGroup & Pick<OrganizationViewProps, 'openPerson' | 'openMore'>) {
  const { t, i18n } = useTranslation('team'), size = useBranchSize(), agentsOf = usePersonAgents(), { focus, children, more, edges } = scene
  const number = (value: number) => new Intl.NumberFormat(i18n.resolvedLanguage).format(value)
  const agentWords = usePhoneAgentWords()
  const memberCount = (seat: ActiveSeat) => phone || typeof seat.agents === 'string' ? agentWords(seat.agents) : number(seat.agents.agent_count)
  const words = (counts: SkyBranch['counts']) => phone ? t('departmentPeople', { count: counts.member_count }) : size.both(counts)
  const left = (rest: { count: number; departments: number }) => !rest.departments ? t('organizationMore', { count: rest.count })
    : t(rest.count ? 'organizationMoreBoth' : 'organizationMoreDepartments', { count: rest.departments, people: rest.count })
  const press = (act: () => void) => (event: React.MouseEvent) => { event.stopPropagation(); act() }
  const seatAct = (seat: ActiveSeat) => () => openPerson(seatTarget(seat))
  const label = ({ x, y, r }: SkyDepartment['focus']) => {
    // Leave 6px on each side between the 116px focus label and the preview column.
    const end = x + (phone ? 52 : 85), start = phone ? Math.max(x - 52, focus.x + 58 + 6) : x - 85
    return vars({ '--x': (start + end) / 2, '--y': y + Math.max(r * 1.25, 13) + 14, '--width': end - start })
  }
  return <>
    <svg className="gg-team-sky-lines" aria-hidden="true">{edges.map(edge => <path key={edge.key} data-end={edge.end} className="gg-team-sky-edge" d={edge.path} data-small={edge.small || undefined} data-dashed={edge.dashed || undefined} />)}</svg>
    <SkyFlow edges={edges} />
    <div className="gg-team-sky-focus" style={vars({ '--x': focus.x, '--y': focus.y + focus.r * 1.25 + 14 })}><strong title={branch.name}>{branch.name}</strong>
      {branch.key !== UNASSIGNED_KEY && <span>{branch.leader ? t('departmentLeader', { name: branch.leader }) : t('departmentNoLeader')}</span>}<span>{words(branch.counts)}</span><small>{t('organizationVisible')}</small></div>
    {children.map(child => <div key={child.key} className="gg-team-sky-row">
      <ButtonPrimitive className="gg-team-sky-word" data-anchor="middle" style={label(child.star)}
        onClick={press(child.kind === 'department' ? () => onOpen(child.branch.key) : seatAct(child.seat))}>
        <strong>{child.kind === 'department' ? child.branch.name : child.seat.name}</strong><span>{child.kind === 'department' ? words(child.branch.counts) : agentsOf(child.seat.agents)}</span>
      </ButtonPrimitive>
      {child.preview.map(item => item.kind === 'group'
        ? <ButtonPrimitive key={item.star.key} className="gg-team-sky-item" style={placed(item.word)}
            onClick={press(() => openGroup(item.owner, item.group))} disabled={item.group.kind === 'restricted'}>
            <b>{birthGroupLabel(item.group, t)}</b>
            <i>{number(item.group.counts.agent_count)}</i>
          </ButtonPrimitive>
        : item.kind === 'agent'
        ? <span key={item.star.key} className="gg-team-sky-item" style={placed(item.word)}><b title={item.agent.name}>{item.agent.name}</b><i>{t(item.agent.bucket)}</i></span>
        : <ButtonPrimitive key={item.star.key} className="gg-team-sky-item" data-member={item.kind === 'person' ? item.seat.id : undefined} style={placed(item.word)} onClick={press(item.kind === 'department' ? () => onOpen(item.branch.key) : seatAct(item.seat))}>
          <b>{item.kind === 'department' ? item.branch.name : item.seat.name}</b>
          <i>{item.kind === 'department' ? t('departmentPeople', { count: item.branch.counts.member_count }) : memberCount(item.seat)}</i></ButtonPrimitive>)}
      {child.rest && <span className="gg-team-sky-item" data-rest={child.kind === 'department' && !child.rest.departments ? 'people' : ''}
        style={vars({ '--x': child.rest.x, '--y': child.rest.y, '--width': child.rest.width })}>
        {child.rest.compactSize ? <span role="img" aria-label={left(child.rest)} style={vars({ '--room': child.rest.compactSize })}>+{number(child.rest.count)}</span>
          : child.kind === 'department' ? left(child.rest) : child.groups ? t('skyMoreGroups', { count: child.rest.count }) : t('organizationMoreAgents', { number: number(child.rest.count) })}</span>}
    </div>)}
    {more && <ButtonPrimitive className="gg-team-sky-word" data-anchor="start" data-single="" style={placed(more.word)} onClick={press(() => openMore(branch.key === UNASSIGNED_KEY ? null : branch.key))}>
      <strong>{left(more)}</strong>{more.agents !== null && <span>{size.agents(more.agents)}</span>}</ButtonPrimitive>}
    {loading && <span className="gg-team-sky-loading" style={vars({ '--x': children[0]?.star.x ?? focus.x + 180, '--y': focus.y })}><LoadingIndicator size="inline" ariaLabel={t('loading')} /></span>}
  </>
}

/** A private group list can still have publicly visible agents. A size bucket never triggers a detail read. */
function usePreviews(context: OrganizationViewProps['context'], seats: ActiveSeat[]) {
  const keys = [context.team_id, context.membership_revision] as const
  const lists = useReplicas(teamBirthGroups, seats.map(seat => [...keys, seat.id, 1, false, undefined]))
  const groups = new Map<string, { rows: BirthGroup[]; total: number }>()
  const flat: ActiveSeat[] = []
  lists.forEach((list, i) => {
    const page = valueOf(list)
    if (page && page.rows.length + page.others.length > 0) {
      groups.set(seats[i].id, { rows: [...page.rows, ...page.others], total: page.total_count })
    } else if (page || (list.state === 'error' && privateGroupList(list.error))) flat.push(seats[i])
  })
  const working = useReplicas(teamMemberAgents, flat.map(seat => [...keys, seat.id, null, 1, AGENTS_READ]))
  const agents = new Map<string, { rows: AgentPreview[]; total: number }>()
  working.forEach((reading, index) => { const value = valueOf(reading); if (value) agents.set(flat[index].id, { rows: value.rows, total: value.total_count }) })
  const failed = lists.find(read => read.state === 'error' && !privateGroupList(read.error)) ?? working.find(read => read.state === 'error')
  return { agents, groups, failed }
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
  const { agents, groups, failed } = usePreviews(context, seats)
  const people = new Map<string, DirectPeople>()
  beside.forEach((reading, index) => { const value = page(reading); if (value) people.set(inside[index].key, value) })
  return { direct, people, agents, groups, loading: Boolean(branch?.direct) && !direct && own.state !== 'error',
    failed: [own, ...beside].find(reading => reading.state === 'error') ?? failed }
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

function StarMap({ context, tree, openPerson, openGroup, openMore, branches, branch, size, scale, navigate }: Pick<SkyProps, 'context' | 'tree' | 'openPerson' | 'openMore'>
  & OpenGroup & { branches: SkyBranch[]; branch?: SkyBranch; size: SkySize; scale: number; navigate: (key: string) => void }) {
  const reads = useDepartmentReads({ context }, branch)
  const overview = useMemo(() => skyOverview(branches, size), [branches, size])
  const focus = branch?.key ?? ROOT_KEY
  const [measured, setMeasured] = useState<{ focus: string; size: SkySize; heights: Map<string, number>; labelStep: number }>()
  const layout = measured?.focus === focus && measured.size === size ? measured : undefined
  const scene = branch && skyDepartment(branch, size, reads.direct, reads.people, reads.agents, reads.groups, layout?.heights, layout?.labelStep)
  const stars = scene?.stars ?? overview.stars
  const { layer, exit } = useSkyFlight(focus, stars, size, scale)
  useLayoutEffect(() => {
    if (!size.phone || !scene) return
    const plane = layer.current!
    const labels = plane.querySelectorAll<HTMLElement>('.gg-team-sky-focus, .gg-team-sky-word, .gg-team-sky-item')
    const measure = () => {
      let next: Map<string, number> | undefined
      let bottom = 0, labelStep = 0
      for (const el of labels) {
        const id = el.dataset.member, height = el.offsetHeight
        if (id && height && height !== layout?.heights.get(id)) (next ??= new Map(layout?.heights)).set(id, height)
        if (el.dataset.anchor === 'middle') labelStep = Math.max(labelStep, height + 24)
        // Use the resting position, independent of the in-flight transform. The legend follows the last label.
        const y = parseFloat(el.style.getPropertyValue('--y'))
        bottom = Math.max(bottom, y + (id || el.dataset.rest === 'people' ? height / 2 : height))
      }
      plane.style.minHeight = Math.ceil(bottom) + 'px'
      if (next || labelStep !== layout?.labelStep) setMeasured({ focus, size, labelStep, heights: next ?? layout?.heights ?? new Map() })
    }
    measure()
    const observer = new ResizeObserver(measure)
    labels.forEach(el => observer.observe(el))
    return () => observer.disconnect()
  }, [focus, size, scene, layout, layer])
  return <>
    {reads.failed && <TeamReadFailed reading={reads.failed} />}
    <div ref={exit} aria-hidden="true" className="gg-team-sky-exit" inert />
    <div key={focus} ref={layer} className="gg-team-sky-scene">
      {scene && branch
        ? <DepartmentScene branch={branch} scene={scene} phone={size.phone} loading={reads.loading} onOpen={navigate} openPerson={openPerson} openGroup={openGroup} openMore={openMore} />
        : <Overview sky={overview} context={context} tree={tree} phone={size.phone} onOpen={navigate} />}
      <SkyStars stars={stars} />
    </div>
  </>
}

// The phone prototype lays out the sky on a 440 px artboard above a separate legend.
const PHONE_WIDTH = 440, LEGEND_GAP = 30

/** The organization as a sky. Pressing a star goes into it; pressing the empty sky goes back up. */
export function TeamOrganizationSky(props: SkyProps) {
  const { context, tree, search, phone, focus, openPerson, openMore, target } = props
  const { t } = useTranslation('team'), stage = useRef<HTMLDivElement>(null), [box, setBox] = useState({ width: 0, height: 0, aboveLegend: 0 })
  useLayoutEffect(() => {
    const canvas = stage.current!, legend = canvas.querySelector<HTMLElement>('.gg-team-canvas-legend')!
    canvas.scrollTop = 0
    const measure = () => {
      const style = getComputedStyle(legend)
      const reserved = legend.offsetHeight + parseFloat(style.marginTop) + parseFloat(style.marginBottom)
      const height = canvas.hasAttribute('data-branch') ? Math.max(1, canvas.clientHeight - reserved) : canvas.clientHeight
      setBox({ width: canvas.clientWidth, height, aboveLegend: legend.offsetTop - LEGEND_GAP })
    }
    const observer = new ResizeObserver(measure)
    measure(); observer.observe(canvas); observer.observe(legend)
    return () => observer.disconnect()
  }, [focus])
  const unassigned = t('unassignedDepartment'), branches = useMemo(() => skyBranches(tree, unassigned), [tree, unassigned])
  // A department someone else has just deleted is no longer there to look at.
  const path = useMemo(() => find(branches, focus), [branches, focus]), branch = path.at(-1)
  const { group, list, seat, reading, crumbs, navigate, back, setListKey, setSelected } = useSkyNavigation(props, path)
  const scale = phone && !branch && box.width ? box.width / PHONE_WIDTH : 1
  const size = useMemo(() => phone && !branch
    ? { phone, width: PHONE_WIDTH, height: Math.max(1, box.aboveLegend / scale) }
    : { phone, width: box.width, height: box.height }, [box, phone, branch, scale])
  const projection = { '--sky-scale': scale, '--sky-width': size.width + 'px', '--sky-height': size.height + 'px' } as CSSProperties
  return <>
    <div className="gg-team-sky-bar">{search}{!phone && crumbs.length > 1 && <nav aria-label={t('organizationChart')}>{crumbs.map((crumb, index) =>
      <ButtonPrimitive key={crumb.key} aria-current={index === crumbs.length - 1 ? 'page' : undefined} onClick={crumb.go}>{crumb.name}</ButtonPrimitive>)}</nav>}</div>
    <div ref={stage} className="gg-team-sky" data-testid="team-sky" data-phone={phone || undefined} data-focus={branch?.key ?? ROOT_KEY} data-branch={phone && branch && !target ? true : undefined} onClick={back}>
      {box.width > 0 && <div className="gg-team-sky-projection" style={projection}>
        <SkyDust width={size.width} height={size.height} depth={crumbs.length - 1} />
        {target ? seat ? <SkyPerson key={seat.id} context={context} seat={seat} group={group} openGroup={next => setSelected({ target, group: next })} />
          : <TeamReadingState reading={reading} />
          : list ? <SkyDepartmentList key={list.key} context={context} branch={list} openPerson={openPerson} openDepartment={navigate} close={back} />
          : <StarMap context={context} tree={tree} size={size} scale={scale} branch={branch} branches={branches} navigate={navigate}
            openGroup={(owner, group) => {
              const person = seatTarget(owner)
              if (!phone) setSelected({ target: person, group })
              openPerson(person)
            }}
            openPerson={openPerson} openMore={phone ? openMore : () => setListKey(focus)} />}
      </div>}
      <OrganizationLegend />
    </div>
  </>
}
