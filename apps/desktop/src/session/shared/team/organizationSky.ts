import type { ActiveSeat, AgentPreview, Department, DepartmentCounts, DepartmentTree } from './organization'
import { DEPARTMENT_CARDS, ROOT_KEY, UNASSIGNED_KEY, type DirectPeople } from './organizationTree'

/** The stage the sky is drawn on, in CSS pixels. */
export type SkySize = { width: number; height: number; phone: boolean }
export type SkyBranch = { key: string; name: string; parent: string; counts: DepartmentCounts; leader: string | null; children: SkyBranch[]
  /** How many of its people are in none of its departments. Someone in two of them counts twice there, so this is at least zero. */ direct: number }
export type SkyStar = { key: string; x: number; y: number; r: number; glow: number; /** The star it flies out of. */ from: string | null
  tone: 'star' | 'dim' | 'more' | 'working' | 'waiting' | 'idle'; seat?: ActiveSeat }
export type SkyWord = { x: number; y: number; width: number; anchor: 'start' | 'middle' | 'end' }

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
/** Bigger teams are bigger and brighter stars, by order of magnitude. */
const radius = (agents: number, max = 20) => Math.min(max, 2 + 2.7 * Math.log10(1 + agents))
const glow = (agents: number) => Math.min(1, .3 + .13 * Math.log10(1 + agents))
/** The same number for the same words, so a star keeps its place from one read to the next. */
function scatter(text: string) {
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619)
  return (hash >>> 0) / 4294967296
}

/** The departments as one tree, the biggest first, with whoever is in none of them last. */
export function skyBranches(tree: Pick<DepartmentTree, 'nodes' | 'unassigned'>, unassignedName: string): SkyBranch[] {
  const below = new Map<string, Department[]>()
  for (const node of tree.nodes) below.set(node.parent_id ?? ROOT_KEY, [...below.get(node.parent_id ?? ROOT_KEY) ?? [], node])
  const branches = (parent: string): SkyBranch[] => (below.get(parent) ?? []).map(node => {
    const children = branches(node.id)
    return { key: node.id, name: node.name, parent, counts: node, leader: node.leader?.name ?? null, children,
      direct: Math.max(0, node.member_count - children.reduce((sum, child) => sum + child.counts.member_count, 0)) }
  }).sort((a, b) => b.counts.member_count - a.counts.member_count)
  const loose = tree.unassigned.member_count
  return [...branches(ROOT_KEY), ...loose ? [{ key: UNASSIGNED_KEY, name: unassignedName, parent: ROOT_KEY, counts: tree.unassigned, leader: null, children: [], direct: loose }] : []]
}

export type SkySector = { branch: SkyBranch; /** The slice of sky to press. */ area: string; /** Null when the side is full: the slice still opens and names it. */ word: SkyWord | null
  trails: { from: SkyStar; to: SkyStar }[]; dots: { x: number; y: number; from: SkyStar }[] }
export const SKY_WORD = { desktop: { line: 38, width: 150 }, phone: { line: 31, width: 92 } }

/** The whole team: one direction per department, from the middle outwards its departments, theirs, and a ring of dots for the people. */
export function skyOverview(branches: SkyBranch[], { width, height, phone }: SkySize): { stars: SkyStar[]; sectors: SkySector[]; center: { x: number; y: number; r: number } } {
  const x = width / 2, y = height / 2 + 4, scale = phone ? Math.min(width / 2 - 88, height / 2 - 74) : Math.min(width / 2 - 196, height / 2 - 70), r = Math.max(phone ? 60 : 110, scale)
  const at = (angle: number, distance: number) => ({ x: x + Math.cos(angle) * distance * r, y: y + Math.sin(angle) * distance * r })
  const weight = (people: number) => Math.sqrt(people) + .6, gap = 1.6
  const turn = Math.PI * 2 / Math.max(1, branches.reduce((sum, branch) => sum + weight(branch.counts.member_count) + gap, 0))
  const stars: SkyStar[] = []
  function spread(branch: SkyBranch, start: number, end: number, depth: number, from: SkyStar | null, sector: SkySector) {
    const angle = (start + end) / 2 + (scatter(branch.key) - .5) * (end - start) * .3
    const star: SkyStar = { key: branch.key, ...at(angle, [.35, .52, .65][Math.min(depth, 2)]), r: radius(branch.counts.agents.agent_count) * (phone ? .36 : .46), glow: .55, from: null, tone: 'star' }
    stars.push(star)
    if (from) sector.trails.push({ from, to: star })
    const parts = [...branch.children.map(child => weight(child.counts.member_count)), ...branch.direct ? [weight(branch.direct)] : []]
    const slice = (end - start) / Math.max(1, parts.reduce((sum, part) => sum + part, 0))
    let cursor = start
    branch.children.forEach((child, index) => { spread(child, cursor, cursor += parts[index] * slice, depth + 1, star, sector) })
    if (!branch.direct) return
    const crowd = clamp(Math.round(Math.sqrt(branch.direct) * .8), 1, 8), room = end - cursor
    for (let i = 0; i < crowd; i++) {
      sector.dots.push({ ...at(cursor + room * (crowd > 1 ? .12 + .76 * i / (crowd - 1) : .5), .79 + scatter(`${branch.key}/${i}`) * .09), from: star })
    }
  }
  // The biggest department points straight down.
  let cursor = Math.PI / 2 - (branches.length ? (weight(branches[0].counts.member_count) + gap) / 2 * turn : 0)
  const spans = branches.map(branch => {
    const start = cursor + gap / 2 * turn, end = start + weight(branch.counts.member_count) * turn
    cursor = end + gap / 2 * turn
    return { branch, start, end }
  })
  const words = overviewWords(spans.map(span => (span.start + span.end) / 2), { x, y, r }, { width, height, phone })
  const sectors = spans.map(({ branch, start, end }, index) => {
    const inner = .12 * r, outer = 1.1 * r, large = end - start > Math.PI ? 1 : 0, [a, b, c, d] = [at(start, .12), at(start, 1.1), at(end, 1.1), at(end, .12)]
    const sector: SkySector = { branch, word: words[index], trails: [], dots: [],
      area: `M${a.x} ${a.y}L${b.x} ${b.y}A${outer} ${outer} 0 ${large} 1 ${c.x} ${c.y}L${d.x} ${d.y}A${inner} ${inner} 0 ${large} 0 ${a.x} ${a.y}Z` }
    spread(branch, start, end, 0, null, sector)
    return sector
  })
  return { stars, sectors, center: { x, y, r } }
}

/** Every name beside its direction without covering another: a column on each side, pushed apart and kept outside the circle. */
function overviewWords(angles: number[], { x, y, r }: { x: number; y: number; r: number }, { width, height, phone }: SkySize): (SkyWord | null)[] {
  const { line, width: most } = phone ? SKY_WORD.phone : SKY_WORD.desktop, ring = r * 1.05 + 12, words: (SkyWord | null)[] = angles.map(() => null)
  const top = phone ? 20 : 24, bottom = height - (phone ? 20 : 24)
  // Straight down is the biggest department's own place.
  if (angles.length) words[0] = { x, y: Math.min(y + ring + 10, bottom), width: most, anchor: 'middle' }
  for (const side of [1, -1]) {
    const floor = (words[0]?.y ?? bottom) - line
    const room = Math.max(1, Math.floor((floor - top) / line) + 1)
    const column = angles.map((angle, index) => ({ index, y: clamp(y + Math.sin(angle) * ring - 4, top, floor), cos: Math.cos(angle) }))
      .filter(item => item.index > 0 && (item.cos >= 0) === (side > 0)).slice(0, room).sort((a, b) => a.y - b.y)
    for (let i = 1; i < column.length; i++) column[i].y = Math.max(column[i].y, column[i - 1].y + line)
    for (let i = column.length - 1, limit = floor; i >= 0; limit = column[i].y - line, i--) column[i].y = Math.min(column[i].y, limit)
    for (const item of column) {
      // Measured where its two lines come closest to the circle.
      const off = Math.max(0, Math.abs(item.y + 6 - y) - line / 2), beside = x + side * Math.max(14, Math.sqrt(Math.max(0, ring * ring - off * off)))
      words[item.index] = { x: beside, y: item.y, anchor: side > 0 ? 'start' : 'end', width: Math.min(most, (side > 0 ? width - beside : beside) - 6) }
    }
  }
  return words
}

export type SkyChild = { key: string; y: number; height: number; star: SkyStar; preview: SkyPreview[]; /** Where the line for what is left over goes. */ rest: { x: number; y: number; width: number; count: number; departments: number } | null }
  & ({ kind: 'department'; branch: SkyBranch } | { kind: 'person'; seat: ActiveSeat })
export type SkyPreview = { star: SkyStar; word: SkyWord } & ({ kind: 'department'; branch: SkyBranch } | { kind: 'person'; seat: ActiveSeat } | { kind: 'agent'; agent: AgentPreview })
export type SkyEdge = { key: string; path: string; small: boolean; dashed: boolean }
export type SkyDepartment = { focus: SkyStar; children: SkyChild[]; more: { star: SkyStar; word: SkyWord; count: number; departments: number } | null; edges: SkyEdge[]; stars: SkyStar[] }
const ROWS = 7

/** The departments shown under this one and how many of its people have a place beside them; the last row says who is left. */
export function skyRows(branch: SkyBranch, people: number): { departments: SkyBranch[]; room: number } {
  if (branch.children.length + people <= ROWS) return { departments: branch.children, room: people }
  const departments = branch.children.slice(0, people ? ROWS - 2 : ROWS - 1)
  return { departments, room: Math.min(people, ROWS - 1 - departments.length) }
}

function curve(from: SkyStar, to: SkyStar, small: boolean, dashed = false): SkyEdge {
  const start = from.x + from.r + 3, end = to.x - to.r - 3, middle = (start + end) / 2, at = (n: number) => Math.round(n * 10) / 10
  return { key: `${from.key}>${to.key}`, small, dashed, path: `M${at(start)} ${at(from.y)}C${at(middle)} ${at(from.y)} ${at(middle)} ${at(to.y)} ${at(end)} ${at(to.y)}` }
}

/** One department: itself on the left, a column of what is in it, and a glimpse of what each of those holds. */
export function skyDepartment(branch: SkyBranch, { width, height, phone }: SkySize, direct: DirectPeople | undefined,
  people: ReadonlyMap<string, DirectPeople>, agents: ReadonlyMap<string, { rows: AgentPreview[]; total: number }>): SkyDepartment {
  const total = direct?.total ?? branch.direct, { departments, room } = skyRows(branch, total), seats = direct?.rows.slice(0, Math.min(room, DEPARTMENT_CARDS)) ?? []
  const left = phone ? 64 : Math.max(96, width * .1), column = left + (width - left) * (phone ? .38 : .33), far = phone ? column + 62 : Math.min(column + (width - column) * .46, width - 180)
  const top = phone ? 12 : 26, bottom = height - (phone ? 62 : 48), middle = (top + bottom) / 2
  const focus: SkyStar = { key: branch.key, x: left, y: middle, r: radius(branch.counts.agents.agent_count, 22), glow: glow(branch.counts.agents.agent_count), from: null, tone: 'star' }
  const rows: ({ kind: 'department'; branch: SkyBranch } | { kind: 'person'; seat: ActiveSeat })[] =
    [...departments.map(child => ({ kind: 'department' as const, branch: child })), ...seats.map(seat => ({ kind: 'person' as const, seat }))]
  const hiddenPeople = direct ? total - seats.length : 0, hiddenDepartments = branch.children.length - departments.length, rest = hiddenPeople > 0 || hiddenDepartments > 0
  const limit = clamp(Math.floor((bottom - top) / Math.max(1, rows.length + Number(rest)) * .9 / 19), 2, 6)
  // Each row takes its final height at once: the names that are still being read arrive in places kept for them.
  const inside = rows.map(row => {
    if (row.kind === 'person') {
      const read = agents.get(row.seat.id), all = read?.total ?? (typeof row.seat.agents === 'string' ? 0 : row.seat.agents.agent_count), space = all > limit ? limit - 1 : limit, shown = read?.rows.slice(0, space) ?? []
      return { lines: Math.min(all, limit), items: shown.map(agent => ({ kind: 'agent' as const, agent })), count: all - (read ? shown.length : Math.min(all, space)), departments: 0 }
    }
    const read = people.get(row.branch.key), count = read?.total ?? row.branch.direct, all = row.branch.children.length + count, space = all > limit ? limit - 1 : limit
    const inner = row.branch.children.slice(0, space), places = Math.min(count, space - inner.length), held = read?.rows.slice(0, places) ?? []
    return { lines: Math.min(all, limit), items: [...inner.map(child => ({ kind: 'department' as const, branch: child })), ...held.map(seat => ({ kind: 'person' as const, seat }))],
      count: count - places, departments: row.branch.children.length - inner.length }
  })
  const weights = rows.map((row, index) => 1.2 + Math.min(6, Math.max(row.kind === 'person' ? 2 : 1, inside[index].lines)))
  const unit = (bottom - top) / Math.max(1, weights.reduce((sum, weight) => sum + weight, 0) + (rest ? 2.4 : 0)), edges: SkyEdge[] = [], stars = [focus]
  let cursor = top
  const children = rows.map((row, index): SkyChild => {
    const tall = weights[index] * unit, y = cursor + tall / 2 - 8, { items, lines, count, departments: hidden } = inside[index]
    cursor += tall
    const key = row.kind === 'department' ? row.branch.key : `${branch.key}/${row.seat.id}`, size = row.kind === 'department' ? row.branch.counts.agents.agent_count : 0
    const star: SkyStar = { key, x: column, y, r: row.kind === 'person' ? 11 : radius(size), glow: glow(size), from: focus.key, tone: 'star', ...row.kind === 'person' ? { seat: row.seat } : {} }
    stars.push(star); edges.push(curve(focus, star, false))
    const step = Math.min(40, tall * .86 / Math.max(1, lines)), first = y - step * (lines - 1) / 2
    const preview = items.map((item, at): SkyPreview => {
      const base = { x: far, y: first + at * step, from: key }
      const dot: SkyStar = item.kind === 'agent' ? { ...base, key: item.agent.id, r: 3.2, glow: 0, tone: item.agent.bucket }
        : item.kind === 'person' ? { ...base, key: `${key}/${item.seat.id}`, r: 8, glow: 0, tone: 'star', seat: item.seat }
          : { ...base, key: item.branch.key, r: radius(item.branch.counts.agents.agent_count) * .5, glow: glow(item.branch.counts.agents.agent_count) * .85, tone: 'star' }
      stars.push(dot); edges.push(curve(star, dot, true))
      return { ...item, star: dot, word: { x: far + dot.r + 9, y: dot.y, anchor: 'start', width: Math.max(40, width - far - dot.r - 13) } }
    })
    return { ...row, key, y, height: tall, star, preview, rest: count + hidden > 0 ? { x: far - 4, y: first + (lines - 1) * step, width: Math.max(40, width - far), count, departments: hidden } : null }
  })
  if (!rest) return { focus, children, more: null, edges, stars }
  const star: SkyStar = { key: `${branch.key}/more`, x: column, y: Math.min(bottom, Math.max(cursor + unit * 1.2, (children.at(-1)?.y ?? top) + (phone ? 62 : 72))), r: 6, glow: 0, from: focus.key, tone: 'more' }
  stars.push(star); edges.push(curve(focus, star, false, true))
  return { focus, children, edges, stars, more: { star, count: hiddenPeople, departments: hiddenDepartments, word: { x: column + 16, y: star.y, anchor: 'start', width: Math.max(60, width - column - 24) } } }
}
