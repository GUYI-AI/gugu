import { useCallback, useDeferredValue, useLayoutEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Avatar } from '@gugu/edition-api/components/Avatar'
import { Button } from '@gugu/edition-api/components/ui/Button'
import { RefreshFailed } from '@gugu/edition-api/components/ui/RefreshFailed'
import { isImeComposing } from '@gugu/edition-api/lib/ime'
import { SearchField } from '@gugu/edition-api/components/ui/SearchField'
import { SegmentedTabs } from '@gugu/edition-api/components/ui/SegmentedTabs'
import { Folder } from '@gugu/edition-api/lib/icons'
import { refreshTag, useReplica, useReplicas, valueOf } from '@gugu/edition-api/lib/replica'
import { ancestorKeys, DEPARTMENT_CARDS, directPeople, organizationCards, ROOT_KEY, UNASSIGNED_KEY, type DirectPeople } from '../domain/organizationTree'
import type { DepartmentTree, RosterFilter } from '../domain/organization'
import type { CurrentTeamContext } from '../domain/types'
import { useTeamSession } from './context'
import { TEAM, teamAgentSearch, teamDepartments, teamRosterPage, teamSeatUsage } from './replicas'
import { TeamReadFailed, TeamReadingState } from './TeamPrimitives'
import { RosterMemberDrawer } from './TeamRosterParts'
import type { DrawerChange } from './TeamRoster'
import { seatTarget, useSeat, type SeatTarget } from './seatLookup'
import { TeamOrganizationCanvas } from './TeamOrganizationCanvas'
import { TeamOrganizationList } from './TeamOrganizationList'
import { TeamOrganizationSky } from './TeamOrganizationSky'

export type OrganizationView = 'sky' | 'tree'
type OrganizationProps = { view: OrganizationView; phone?: boolean; onDrawerChange?: DrawerChange; openMembers: (filter: RosterFilter) => void }

/** The page's own switch, drawn in its heading on desktop and above the search on the phone. */
export function OrganizationViewTabs({ view, onChange }: { view: OrganizationView; onChange: (view: OrganizationView) => void }) {
  const { t } = useTranslation('team')
  return <div className="gg-team-organization-view"><SegmentedTabs ariaLabel={t('organizationChart')} value={view} onChange={onChange}
    items={[{ value: 'sky', label: t('organizationSky') }, { value: 'tree', label: t('organizationTree') }]} /></div>
}

/** The organization as a sky, or as a tree: a canvas of cards on desktop, the same cards as an indented list on the phone. */
export function TeamOrganization(props: OrganizationProps) {
  const context = useTeamSession().context!
  const reading = useReplica(teamDepartments, [context.team_id, context.membership_revision]), tree = valueOf(reading)
  if (!tree) return <TeamReadingState reading={reading} />
  return <div className="gg-team-page gg-team-organization" data-testid="team-page" data-section="organization" data-phone={props.phone || undefined}>
    <RefreshFailed reading={reading} />
    <OrganizationContent context={context} tree={tree} {...props} />
  </div>
}

/** The first people of every open department on screen. */
function useDirectPeople(context: CurrentTeamContext, tree: DepartmentTree, open: ReadonlySet<string>, drawn: boolean) {
  const keys = useMemo(() => {
    if (!drawn) return []
    const visible = tree.nodes.filter(node => node.direct_member_count > 0 && open.has(node.id)
      && ancestorKeys(tree.nodes, node.parent_id).every(key => open.has(key))).map(node => node.id)
    return open.has(ROOT_KEY) && open.has(UNASSIGNED_KEY) && tree.unassigned.member_count > 0 ? [...visible, UNASSIGNED_KEY] : visible
  }, [tree, open, drawn])
  const readings = useReplicas(teamRosterPage, keys.map(key => [context.team_id, context.membership_revision, {
    tab: 'active' as const, filter: key === UNASSIGNED_KEY ? { include_unassigned: true } : { unit_ids: [key] }, directOnly: true,
    page: 1, pageSize: DEPARTMENT_CARDS, viewer: context.role }]))
  const people = new Map<string, DirectPeople>()
  readings.forEach((reading, index) => {
    const page = valueOf(reading)
    if (page) people.set(keys[index], directPeople(page))
  })
  return { people, failed: readings.find(reading => reading.state === 'error') }
}

function useOrganization(context: CurrentTeamContext, tree: DepartmentTree, drawn: boolean) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set([ROOT_KEY]))
  const [draftUnder, setDraftUnder] = useState<string | null>(null), [selected, setSelected] = useState<string | null>(null)
  const { people, failed } = useDirectPeople(context, tree, open, drawn)
  const cards = organizationCards({ tree, team: context.team_name, open, people, draftUnder })
  return { cards, failed, draftUnder, setDraftUnder, selected, setSelected,
    /** Closing a department closes everything under it. */
    toggle: (key: string) => setOpen(previous => {
      if (!previous.has(key)) return new Set([...previous, key])
      return new Set([...previous].filter(id => id !== key && key !== ROOT_KEY && !ancestorKeys(tree.nodes, id === UNASSIGNED_KEY ? null : id).includes(key)))
    }),
    reveal: (unitId: string | null) => setOpen(previous => new Set([...previous, ...ancestorKeys(tree.nodes, unitId)])) }
}
export type OrganizationState = ReturnType<typeof useOrganization>

function OrganizationContent({ context, tree, view, phone = false, onDrawerChange, openMembers }: OrganizationProps & { context: CurrentTeamContext; tree: DepartmentTree }) {
  const organization = useOrganization(context, tree, view === 'tree'), [focus, setFocus] = useState(ROOT_KEY)
  const [target, setTarget] = useState<SeatTarget | null>(null)
  const { setSelected } = organization
  const close = useCallback(() => { setTarget(null); setSelected(null) }, [setSelected])
  const openPerson = useCallback((next: SeatTarget) => setTarget(next), [])
  const openDepartment = (unitId: string) => { organization.reveal(unitId); organization.setSelected(unitId); setFocus(unitId); setTarget(null) }
  const more = (unitId: string | null) => openMembers(unitId ? { unit_ids: [unitId] } : { include_unassigned: true })
  const search = <OrganizationSearch phone={phone} context={context} tree={tree} onPerson={openPerson} onDepartment={openDepartment} />
  const cards = { context, tree, organization, openPerson, openMore: more }
  const desktopSky = view === 'sky' && !phone
  return <>
    {view === 'tree' && organization.failed && <TeamReadFailed reading={organization.failed} />}
    {view === 'sky' ? <TeamOrganizationSky {...cards} search={search} phone={phone} focus={focus} setFocus={openDepartment} target={desktopSky ? target : null} closePerson={close} />
      : phone ? <TeamOrganizationList {...cards} search={search} /> : <TeamOrganizationCanvas {...cards} search={search} drawerOpen={target !== null} />}
    {target && !desktopSky && <SeatDrawer key={target.id} context={context} tree={tree} target={target} phone={phone} close={close} onDrawerChange={onDrawerChange} />}
  </>
}

/** The same member drawer as the roster, for someone opened from the tree or a search. */
function SeatDrawer({ context, tree, target, phone, close, onDrawerChange }: {
  context: CurrentTeamContext; tree: DepartmentTree; target: SeatTarget; phone: boolean; close: () => void; onDrawerChange?: DrawerChange
}) {
  const admin = context.role !== 'member', { seat, reading } = useSeat(context, target)
  const usageReading = useReplica(teamSeatUsage, admin ? [context.team_id, context.membership_revision, context.role, [target.id]] : null)
  const usage = usageReading.state === 'value' && !usageReading.error ? usageReading.value.members.find(value => value.member_id === target.id) : undefined
  useLayoutEffect(() => {
    onDrawerChange?.(close)
    return () => onDrawerChange?.(null)
  }, [close, onDrawerChange])
  if (!seat) return <aside className="gg-team-drawer gg-team-roster-drawer" aria-label={target.query}><TeamReadingState reading={reading} /></aside>
  return <RosterMemberDrawer member={seat} nodes={tree.nodes} ownContext={context} usage={usage} cap={usage && { ...usage, name: seat.name }}
    close={close} refreshCaps={() => refreshTag(TEAM)}
    editing={admin ? { context, phone, revision: tree.organization_revision, settings: tree.settings } : undefined} />
}

const PEOPLE_FOUND = 4, AGENTS_FOUND = 6
/** Several agents can share a name, so a search lists what it found and never jumps to the first. */
function OrganizationSearch({ context, tree, phone, onPerson, onDepartment }: {
  phone: boolean; context: CurrentTeamContext; tree: DepartmentTree; onPerson: (target: SeatTarget) => void; onDepartment: (unitId: string) => void
}) {
  const { t } = useTranslation('team'), [query, setQuery] = useState(''), search = useDeferredValue(query.trim().normalize())
  const args = [context.team_id, context.membership_revision] as const
  const people = useReplica(teamRosterPage, search ? [...args, { tab: 'active', filter: { query: search }, page: 1, pageSize: PEOPLE_FOUND, viewer: context.role }] : null, { keepPrevious: true })
  const agents = useReplica(teamAgentSearch, search ? [...args, search, AGENTS_FOUND] : null, { keepPrevious: true })
  const departments = search ? tree.nodes.filter(node => node.name.normalize().toLowerCase().includes(search.toLowerCase())) : []
  const found = valueOf(people), matches = valueOf(agents)
  const done = (act: () => void) => { setQuery(''); act() }
  const failed = people.state === 'error' ? people : agents.state === 'error' ? agents : null
  return <div className="gg-team-organization-search" onKeyDown={event => {
    if (isImeComposing(event)) { event.stopPropagation(); return }
    if (event.key === 'Escape' && query) { event.stopPropagation(); setQuery('') }
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.currentTarget.querySelector<HTMLButtonElement>('[role=group] button')?.click()
  }}>
    <SearchField value={query} maxLength={254} placeholder={t(phone ? 'searchOrganizationPhone' : 'searchOrganization')} onChange={event => setQuery(event.target.value)} />
    {search && <div className="gg-team-organization-results gg-team-glass" role="group" aria-label={t('searchOrganization')}>
      {/* Each kind shows as it arrives: a slow agent search does not hold back a department. */}
      {found && matches && <small>{t('organizationFound', { people: found.total_count + departments.length, agents: matches.total_count })}</small>}
      {departments.slice(0, PEOPLE_FOUND).map(node => <Button key={node.id} variant="ghost" onClick={() => done(() => onDepartment(node.id))}>
        <span className="gg-team-mail-icon"><Folder size={14} /></span><strong>{node.name}</strong><span>{t('departmentPeople', { count: node.member_count })}</span>
      </Button>)}
      {found?.rows.map(person => person.state === 'active' && <Button key={person.id} variant="ghost" onClick={() => done(() => onPerson(seatTarget(person)))}>
        <Avatar name={person.name} avatarUrl={person.avatar} seed={person.identity_id} isAgent={false} size="sm" /><strong>{person.name}</strong>
        <span>{tree.nodes.find(node => node.id === person.unit_ids[0])?.name ?? t('unassignedDepartment')}</span>
      </Button>)}
      {matches?.rows.map(agent => <Button key={agent.id} variant="ghost" onClick={() => done(() => onPerson({ id: agent.owner.member_id, query: agent.owner.name }))}>
        <Avatar name={agent.name} avatarUrl={agent.avatar} seed={agent.id} isAgent size="sm" /><strong>{agent.name}</strong>
        <span><i data-state={agent.bucket} />{agent.owner.name}</span>
      </Button>)}
      {(failed || !found || !matches) && <TeamReadingState reading={failed ?? (found ? agents : people)} />}
    </div>}
  </div>
}
