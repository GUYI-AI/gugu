import type { ActiveSeat, Department, DepartmentCounts, DepartmentTree, RosterPage } from './organization'

/** A department shows at most this many cards; the rest of its people are one card that opens their list. */
export const DEPARTMENT_CARDS = 8
export const ROOT_KEY = 'root', UNASSIGNED_KEY = 'unassigned'

type Card = { key: string; parent: string | null; depth: number }
export type BranchCard = Card & { kind: 'root' | 'department' | 'unassigned'; name: string; department: Department | null
  counts: DepartmentCounts; open: boolean; /** How many cards it holds. */ children: number }
export type PersonCard = Card & { kind: 'person'; seat: ActiveSeat; unitId: string | null; agents: ActiveSeat['agents'] }
export type MoreCard = Card & { kind: 'more'; unitId: string | null; count: number; /** Those people's agents, as far as the viewer can see them. */ agents: number }
/** A department being named, before it exists. */
export type DraftCard = Card & { kind: 'draft' }
export type PendingCard = Card & { kind: 'pending' }
export type OrganizationCard = BranchCard | PersonCard | MoreCard | DraftCard | PendingCard
/** The first people placed directly in one department (or in none), how many there are, and how many agents they all have. */
export type DirectPeople = { rows: ActiveSeat[]; total: number; agents: number }
export const directPeople = (page: RosterPage): DirectPeople => ({ rows: page.rows.filter((row): row is ActiveSeat => row.state === 'active'),
  total: page.total_count, agents: page.direct_agent_count! })

export const isBranch = (card: OrganizationCard): card is BranchCard => card.kind === 'root' || card.kind === 'department' || card.kind === 'unassigned'

/** How many of a department's direct people get a card of their own beside its subdepartments, and the cards they take with the one for the rest. */
function shownPeople(total: number, departments: number) {
  const room = departments + total <= DEPARTMENT_CARDS ? total : Math.max(0, DEPARTMENT_CARDS - 1 - departments)
  return { room, cards: Math.min(total, room + 1) }
}

export function remainingAgents({ agents }: DirectPeople, seats: ActiveSeat[]) {
  return agents - seats.reduce((sum, seat) => {
    const shown = seat.department_agents ?? seat.agents
    return sum + (typeof shown === 'string' ? 0 : shown.agent_count)
  }, 0)
}

/** The people working directly in one department, after its subdepartments have taken their cards. */
function peopleCards(inner: { parent: string; depth: number }, unitId: string | null, page: DirectPeople, departments: number): OrganizationCard[] {
  const { rows, total } = page
  const { room } = shownPeople(total, departments)
  const cards = rows.slice(0, room).map((seat): PersonCard => (
    { ...inner, kind: 'person', key: `${inner.parent}/${seat.id}`, seat, unitId, agents: seat.department_agents ?? seat.agents }))
  const count = total - cards.length
  if (count <= 0) return cards
  return [...cards, { ...inner, kind: 'more', key: `${inner.parent}/more`, unitId, count, agents: remainingAgents(page, cards.map(card => card.seat)) }]
}

/** The organization as cards in reading order, each after its parent: departments first, then whoever is working there. */
export function organizationCards({ tree, team, open, people, draftUnder }: {
  tree: Pick<DepartmentTree, 'nodes' | 'total' | 'unassigned'>; team: string; open: ReadonlySet<string>
  people: ReadonlyMap<string, DirectPeople>; draftUnder?: string | null
}): OrganizationCard[] {
  const below = new Map<string, Department[]>()
  for (const node of tree.nodes) {
    const parent = node.parent_id ?? ROOT_KEY
    below.set(parent, [...below.get(parent) ?? [], node])
  }
  const cards: OrganizationCard[] = []
  function branch(card: Omit<BranchCard, 'open' | 'children'>) {
    const { key, depth } = card, inner = { parent: key, depth: depth + 1 }
    const departments = below.get(key) ?? [], loose = card.kind === 'root' && tree.unassigned.member_count > 0
    const direct: DirectPeople | undefined = card.kind === 'root' ? { rows: [], total: 0, agents: 0 } : people.get(key)
    const total = direct?.total ?? card.department?.direct_member_count ?? card.counts.member_count
    const children = departments.length + Number(loose) + shownPeople(total, departments.length).cards
    const expanded = open.has(key) && children !== 0 || draftUnder === key
    cards.push({ ...card, open: expanded, children })
    if (!expanded) return
    for (const node of departments) branch({ ...inner, kind: 'department', key: node.id, name: node.name, department: node, counts: node })
    if (loose) branch({ ...inner, kind: 'unassigned', key: UNASSIGNED_KEY, name: '', department: null, counts: tree.unassigned })
    if (draftUnder === key) cards.push({ ...inner, kind: 'draft', key: `${key}/draft` })
    if (direct) cards.push(...peopleCards(inner, card.department?.id ?? null, direct, departments.length))
    else if (total !== 0) cards.push({ ...inner, kind: 'pending', key: `${key}/pending` })
  }
  branch({ kind: 'root', key: ROOT_KEY, parent: null, depth: 0, name: team, department: null, counts: tree.total })
  return cards
}

export const CARD = { width: 208, height: 66, column: 265, gap: 14 }
export type Placement = ReadonlyMap<string, { x: number; y: number }>
/** Columns by depth; a parent sits halfway between its first and last card. */
export function placeCards(cards: OrganizationCard[]): Placement {
  const below = new Map<string, OrganizationCard[]>(), placed = new Map<string, { x: number; y: number }>()
  for (const card of cards) if (card.parent !== null) below.set(card.parent, [...below.get(card.parent) ?? [], card])
  let slot = 0
  function place(card: OrganizationCard): number {
    const ys = (below.get(card.key) ?? []).map(place)
    const y = ys.length ? (ys[0] + ys[ys.length - 1]) / 2 : slot++ * (CARD.height + CARD.gap)
    placed.set(card.key, { x: card.depth * CARD.column, y })
    return y
  }
  if (cards.length) place(cards[0])
  return placed
}

/** A department and everything under it: where it cannot move. */
export function departmentSubtree(nodes: Department[], id: string): Set<string> {
  const found = new Set([id])
  for (let size = 0; size !== found.size;) {
    size = found.size
    for (const node of nodes) if (node.parent_id && found.has(node.parent_id)) found.add(node.id)
  }
  return found
}

export function ancestorKeys(nodes: Department[], id: string | null): string[] {
  const byId = new Map(nodes.map(node => [node.id, node])), keys = [ROOT_KEY]
  for (let node = id ? byId.get(id) : undefined; node; node = node.parent_id ? byId.get(node.parent_id) : undefined) keys.push(node.id)
  return keys
}
