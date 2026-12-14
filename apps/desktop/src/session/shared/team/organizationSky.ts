import type { ActiveSeat, AgentPreview, BirthGroup, Department, DepartmentCounts, DepartmentTree } from './organization'
import { DEPARTMENT_CARDS, remainingAgents, ROOT_KEY, UNASSIGNED_KEY, type DirectPeople } from './organizationTree'

/** The stage the sky is drawn on, in CSS pixels. */
export type SkySize = { width: number; height: number; phone: boolean }
export type SkyBranch = { key: string; name: string; parent: string; counts: DepartmentCounts; leader: string | null; children: SkyBranch[]
  /** How many people are in it directly. */ direct: number }
export type SkyStar = { key: string; x: number; y: number; r: number; glow: number; /** The star it flies out of. */ from: string | null; crowd?: string
  tone: 'star' | 'dim' | 'more' | 'working' | 'waiting' | 'idle'; seat?: ActiveSeat }
export type SkyWord = { x: number; y: number; width: number; anchor: 'start' | 'middle' | 'end' }

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
/** Bigger teams are bigger and brighter stars, by order of magnitude. */
const radius = (agents: number, max = 20) => Math.min(max, 2 + 2.7 * Math.log10(1 + agents))
const glow = (agents: number) => Math.min(1, .3 + .13 * Math.log10(1 + agents))
/** The same number for the same words, so a star keeps its place from one read to the next. */
// The original geometry appends one fixed UTF-16 code unit before hashing the point index.
// Keep the three salts independent of the UI language and the database's generated identifiers.
const offsetSeed = 0x504f, angleSeed = 0x4eba, distanceSeed = 0x8fdc
export function skyHash(text: string, salt?: number, index?: number) {
  let hash = 2166136261
  for (const ch of text) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619)
  if (salt !== undefined) hash = Math.imul(hash ^ salt, 16777619)
  if (index !== undefined) for (const ch of String(index)) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619)
  return (hash >>> 0) / 4294967296
}

/** The departments as one tree, the biggest first, with whoever is in none of them last. */
export function skyBranches(tree: Pick<DepartmentTree, 'nodes' | 'unassigned'>, unassignedName: string): SkyBranch[] {
  const below = new Map<string, Department[]>()
  for (const node of tree.nodes) below.set(node.parent_id ?? ROOT_KEY, [...below.get(node.parent_id ?? ROOT_KEY) ?? [], node])
  const branches = (parent: string): SkyBranch[] => (below.get(parent) ?? []).map(node => {
    const children = branches(node.id)
    return { key: node.id, name: node.name, parent, counts: node, leader: node.leader?.name ?? null, children, direct: node.direct_member_count }
  }).sort((a, b) => b.counts.member_count - a.counts.member_count)
  const loose = tree.unassigned.member_count
  return [...branches(ROOT_KEY), ...loose ? [{ key: UNASSIGNED_KEY, name: unassignedName, parent: ROOT_KEY, counts: tree.unassigned, leader: null, children: [], direct: loose }] : []]
}

export type SkySector = { branch: SkyBranch; /** The slice of sky to press. */ area: string; /** Null when the side is full: the slice still opens and names it. */ word: SkyWord | null
  trails: { from: SkyStar; to: SkyStar }[]; dots: { from: SkyStar; to: SkyStar }[] }
export const SKY_WORD = { desktop: { line: 38, width: 150 }, phone: { line: 30, width: 132 } }

/** The whole team: one direction per department, from the middle outwards its departments, theirs, and a ring of dots for the people. */
export function skyOverview(branches: SkyBranch[], { width, height, phone }: SkySize): { stars: SkyStar[]; sectors: SkySector[]; center: { x: number; y: number; r: number } } {
  const x = width / 2, y = height / 2 + 4
  const r = phone ? Math.max(36, Math.min(width / 2 - 118, height / 2 - 74)) : Math.max(150, Math.min(width / 2 - 196, height / 2 - 70))
  const scale = clamp(r / 300, phone ? .8 : 1, 1.5)
  const at = (angle: number, distance: number) => ({ x: x + Math.cos(angle) * distance * r, y: y + Math.sin(angle) * distance * r })
  const weight = (people: number) => Math.sqrt(people) + .6, gap = 1.6
  const turn = Math.PI * 2 / Math.max(1, branches.reduce((sum, branch) => sum + weight(branch.counts.member_count) + gap, 0))
  const stars: SkyStar[] = []
  function spread(branch: SkyBranch, start: number, end: number, depth: number, from: SkyStar | null, sector: SkySector) {
    const angle = (start + end) / 2 + (skyHash(branch.name, offsetSeed) - .5) * (end - start) * .3
    const star: SkyStar = { key: branch.key, ...at(angle, [.35, .52, .65][Math.min(depth, 2)]), r: radius(branch.counts.agents.agent_count) * (phone ? .36 : .46), glow: .55, from: from?.key ?? null, tone: 'star' }
    stars.push(star)
    if (from) sector.trails.push({ from, to: star })
    const parts = [...branch.children.map(child => weight(child.counts.member_count)), ...branch.direct ? [weight(branch.direct)] : []]
    const slice = (end - start) / Math.max(1, parts.reduce((sum, part) => sum + part, 0))
    let cursor = start
    branch.children.forEach((child, index) => { spread(child, cursor, cursor += parts[index] * slice, depth + 1, star, sector) })
    if (!branch.direct) return
    const crowd = clamp(Math.round(Math.sqrt(branch.direct) * .8), 1, 8), room = end - cursor
    for (let i = 0; i < crowd; i++) {
      const a = cursor + room * (crowd > 1 ? .12 + .76 * i / (crowd - 1) : .5) + (skyHash(branch.name, angleSeed, i) - .5) * room * .06
      const to: SkyStar = { key: branch.key + '/crowd/' + i, ...at(a, .79 + skyHash(branch.name, distanceSeed, i) * .09),
        r: (phone ? 1.3 : 1.8) * scale, crowd: sector.branch.key, from: star.key, tone: 'star', glow: .4 }
      sector.dots.push({ from: star, to })
      stars.push(to)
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
  if (angles.length) words[0] = { x, y: Math.min(y + ring + 12, bottom), width: most, anchor: 'middle' }
  for (const side of [1, -1]) {
    const floor = (words[0]?.y ?? bottom) - line
    const room = Math.max(1, Math.floor((floor - top) / line) + 1)
    const column = angles.map((angle, index) => {
      const cos = Math.cos(angle), sin = Math.sin(angle)
      const label = y + sin * ring + (Math.abs(cos) > .3 ? -4 : sin > 0 ? 12 : phone ? -17 : -20)
      return { index, cos, y: clamp(label, top, floor) }
    })
      .filter(item => item.index > 0 && (item.cos >= 0) === (side > 0)).slice(0, room).sort((a, b) => a.y - b.y)
    for (let i = 1; i < column.length; i++) column[i].y = Math.max(column[i].y, column[i - 1].y + line)
    for (let i = column.length - 1, limit = floor; i >= 0; limit = column[i].y - line, i--) column[i].y = Math.min(column[i].y, limit)
    for (const item of column) {
      // Keep the prototype's radial anchor. Split the two labels at the top around the vertical axis.
      // A label pushed along its column must also clear the rim at the new height.
      const off = Math.max(0, Math.abs(item.y + 6 - y) - line / 2)
      const rim = Math.sqrt(Math.max(0, (r * .9 + 10) ** 2 - off ** 2))
      const beside = x + side * Math.max(rim, Math.abs(item.cos) <= .3 ? 6 : Math.abs(item.cos) * ring)
      words[item.index] = { x: beside, y: item.y, anchor: side > 0 ? 'start' : 'end', width: Math.min(most, (side > 0 ? width - beside : beside) - 6) }
    }
  }
  return words
}

export type SkyChild = { key: string; y: number; height: number; star: SkyStar; word: SkyWord; preview: SkyPreview[]; groups?: boolean; /** Where the line for what is left over goes. */ rest: { x: number; y: number; width: number; count: number; departments: number; compactSize?: number } | null }
  & ({ kind: 'department'; branch: SkyBranch } | { kind: 'person'; seat: ActiveSeat })
export type SkyPreview = { star: SkyStar; word: SkyWord } & ({ kind: 'department'; branch: SkyBranch } | { kind: 'person'; seat: ActiveSeat } | { kind: 'agent'; agent: AgentPreview } | { kind: 'group'; group: BirthGroup; owner: ActiveSeat })
export type SkyEdge = { key: string; end: string; path: string; length: number; small: boolean; dashed: boolean }
export type SkyDepartment = { focus: SkyStar; children: SkyChild[]; more: { star: SkyStar; word: SkyWord; count: number; departments: number; agents: number | null } | null; edges: SkyEdge[]; stars: SkyStar[] }
const ROWS = 7
const PHONE_MEMBER_GAP = 6, PHONE_MEMBER_MIN_HEIGHT = 48

/** The departments shown under this one and how many of its people have a place beside them; the last row says who is left. */
export function skyRows(branch: SkyBranch, people: number): { departments: SkyBranch[]; room: number } {
  if (branch.children.length + people <= ROWS) return { departments: branch.children, room: people }
  const departments = branch.children.slice(0, people ? ROWS - 2 : ROWS - 1)
  return { departments, room: Math.min(people, ROWS - 1 - departments.length) }
}

/** A straight ray ends just outside each core. Short rays inside the two stars disappear. */
export function skyRay({ from, to }: { from: SkyStar; to: SkyStar }) {
  const d = Math.hypot(to.x - from.x, to.y - from.y)
  if (d < from.r + to.r + 3) return null
  const ux = (to.x - from.x) / d, uy = (to.y - from.y) / d, ra = from.r * 1.15 + 1.5, rb = to.r * 1.15 + 1.5
  return { x1: from.x + ux * ra, y1: from.y + uy * ra, x2: to.x - ux * rb, y2: to.y - uy * rb }
}

const tenth = (n: number) => Math.round(n * 10) / 10

/** A sector's crowd has one ink and no individual hit targets. Keep each trajectory, batch the SVG paths. */
export function skyCrowd(dots: SkySector['dots'], ratio = 1) {
  let rays = '', cores = ''
  for (const edge of dots) {
    const ray = skyRay(edge)
    if (ray) rays += 'M' + tenth(ray.x1 / ratio) + ' ' + tenth(ray.y1 / ratio) + 'L' + tenth(ray.x2 / ratio) + ' ' + tenth(ray.y2 / ratio)
    const { x, y, r } = edge.to
    const radius = tenth(r / ratio), arc = 'a' + radius + ' ' + radius + ' 0 1 0 '
    cores += 'M' + tenth((x - r) / ratio) + ' ' + tenth(y / ratio) + arc + 2 * radius + ' 0' + arc + -2 * radius + ' 0'
  }
  return { rays, cores }
}

export function skyCurve(from: SkyStar, to: SkyStar, small: boolean, dashed = false): SkyEdge {
  const start = from.x + from.r + 3, end = to.x - to.r - 3, middle = (start + end) / 2, at = (n: number) => Math.round(n * 10) / 10
  return { key: `${from.key}>${to.key}`, end: to.key, small, dashed, length: Math.hypot(end - start, to.y - from.y) * 1.08, path: `M${at(start)} ${at(from.y)}C${at(middle)} ${at(from.y)} ${at(middle)} ${at(to.y)} ${at(end)} ${at(to.y)}` }
}

function groupStar(group: BirthGroup, base: Pick<SkyStar, 'from' | 'x' | 'y'>): SkyStar {
  const { working, waiting, agent_count } = group.counts
  return { ...base, key: base.from + '/group/' + (group.kind === 'group' ? group.id : group.kind),
    r: clamp(2.2 + .7 * Math.log2(1 + agent_count), 2.8, 6.5), glow: 0, tone: working ? 'working' : waiting ? 'waiting' : 'idle' }
}

function departmentColumns(width: number, phone: boolean, countsOnly: boolean) {
  const left = phone ? 64 : Math.max(96, width * .1)
  const half = phone ? 52 : 85
  // The focus label is 116px wide. A column of signed counts leaves room for the full middle label.
  const clear = 58 + PHONE_MEMBER_GAP
  const minOffset = phone && countsOnly ? clear + half : 0
  const column = left + Math.max(minOffset, (width - left) * (phone ? .38 : .33))
  const far = phone ? column + 62 : Math.min(column + (width - column) * .46, width - 180)
  const start = phone ? Math.max(column - half, left + clear) : column - half, end = column + half
  return { left, column, far, label: { x: (start + end) / 2, width: end - start, anchor: 'middle' as const } }
}

/** One department: itself on the left, a column of what is in it, and a glimpse of what each of those holds. */
export function skyDepartment(branch: SkyBranch, { width, height, phone }: SkySize, direct: DirectPeople | undefined,
  people: ReadonlyMap<string, DirectPeople>, agents: ReadonlyMap<string, { rows: AgentPreview[]; total: number }>,
  groups: ReadonlyMap<string, { rows: BirthGroup[]; total: number }> = new Map(), memberHeights?: ReadonlyMap<string, number>,
  layout?: { labelStep: number; focusBelow: number }): SkyDepartment {
  const labelStep = layout?.labelStep ?? 0
  const total = direct?.total ?? branch.direct, { departments, room } = skyRows(branch, total), seats = direct?.rows.slice(0, Math.min(room, DEPARTMENT_CARDS)) ?? []
  const top = phone ? 12 : 26, available = Math.max(1, height - (phone ? 0 : 48) - top)
  const rows: ({ kind: 'department'; branch: SkyBranch } | { kind: 'person'; seat: ActiveSeat })[] =
    [...departments.map(child => ({ kind: 'department' as const, branch: child })), ...seats.map(seat => ({ kind: 'person' as const, seat }))]
  const hiddenPeople = direct ? total - seats.length : 0, hiddenDepartments = branch.children.length - departments.length, rest = hiddenPeople > 0 || hiddenDepartments > 0
  const previewLimit = clamp(Math.floor(available / Math.max(1, rows.length + Number(rest)) * .9 / 19), 2, 6)
  // Reserve space for pending previews without exposing a partial count as a group total.
  const contents = (row: typeof rows[number], limit: number) => {
    if (row.kind === 'person') {
      const visible = groups.get(row.seat.id)
      if (visible) {
        const shown = visible.rows.slice(0, visible.total > limit ? limit - 1 : limit)
        // Private chats and the restricted bucket are not part of the named group count.
        const count = visible.total - shown.filter(group => group.kind === 'group').length
        return { lines: shown.length + Number(count > 0), items: shown.map(group => ({ kind: 'group' as const, group, owner: row.seat })),
          count, departments: 0, groups: true }
      }
      const read = agents.get(row.seat.id), all = read?.total ?? (typeof row.seat.agents === 'string' ? 0 : row.seat.agents.agent_count), space = all > limit ? limit - 1 : limit, shown = read?.rows.slice(0, space) ?? []
      return { lines: Math.min(all, limit), items: shown.map(agent => ({ kind: 'agent' as const, agent })), count: read ? all - shown.length : 0, departments: 0 }
    }
    const read = people.get(row.branch.key), count = read?.total ?? row.branch.direct, all = row.branch.children.length + count, space = all > limit ? limit - 1 : limit
    const inner = row.branch.children.slice(0, space), places = Math.min(count, space - inner.length), held = read?.rows.slice(0, places) ?? []
    return { lines: Math.min(all, limit), items: [...inner.map(child => ({ kind: 'department' as const, branch: child })), ...held.map(seat => ({ kind: 'person' as const, seat }))],
      count: count - places, departments: row.branch.children.length - inner.length }
  }
  const inside = rows.map(row => contents(row, previewLimit))
  const weights = rows.map((row, index) => 1.2 + Math.min(6, Math.max(row.kind === 'person' ? 2 : 1, inside[index].lines)))
  const unit = available / Math.max(1, weights.reduce((sum, weight) => sum + weight, 0) + (rest ? 2.4 : 0))
  // Keep preview capacity tied to the viewport. Extra space for the labels should not itself reveal more people.
  const plans = rows.map((row, index) => {
    const budget = weights[index] * unit
    const members = phone && row.kind === 'department' && row.branch.direct > 0
    // Measure the full candidate list before truncating it. A wrapped count can itself push a member into overflow.
    const memberStep = PHONE_MEMBER_GAP + Math.max(PHONE_MEMBER_MIN_HEIGHT, ...inside[index].items.map(item =>
      item.kind === 'person' ? memberHeights?.get(item.seat.id) ?? 0 : 0))
    const capacity = Math.max(1, Math.floor((budget + PHONE_MEMBER_GAP) / memberStep))
    const preview = members && capacity < inside[index].lines ? contents(row, capacity) : inside[index]
    const height = phone ? Math.max(budget, labelStep, members ? memberStep * preview.lines : 0) : budget
    const compact = members && !preview.departments && preview.lines === 1 && preview.count > 0
    return { height, preview, compact, step: members ? memberStep : Math.min(40, height * .86 / Math.max(1, preview.lines)) }
  })
  const { left, column, far, label } = departmentColumns(width, phone, plans.every(plan => plan.compact))
  const rowsHeight = plans.reduce((sum, plan) => sum + plan.height, 0)
  const bottom = top + Math.max(available, rowsHeight + (rest ? unit * 2.4 : 0))
  const focus: SkyStar = { key: branch.key, x: left, y: (top + bottom) / 2, r: radius(branch.counts.agents.agent_count, 22), glow: glow(branch.counts.agents.agent_count), from: null, tone: 'star' }
  const edges: SkyEdge[] = [], stars = [focus]
  // A tall focus caption can set the scroll extent. Keep the last star in the same viewport as its bottom.
  const lastCenter = top + rowsHeight - (plans.at(-1)?.height ?? 0) / 2
  const shift = phone && layout ? Math.max(0, Math.ceil(focus.y + layout.focusBelow) - height - lastCenter) : 0
  let cursor = top + shift
  const children = rows.map((row, index): SkyChild => {
    const { height: tall, preview: { items, lines, count, departments: hidden }, compact, step } = plans[index]
    const y = cursor + tall / 2
    cursor += tall
    const key = row.kind === 'department' ? row.branch.key : `${branch.key}/${row.seat.id}`, size = row.kind === 'department' ? row.branch.counts.agents.agent_count : 0
    const star: SkyStar = { key, x: column, y, r: row.kind === 'person' ? Math.max(11, radius(size)) : radius(size), glow: glow(size), from: focus.key, tone: 'star', ...row.kind === 'person' ? { seat: row.seat } : {} }
    stars.push(star); edges.push(skyCurve(focus, star, false))
    const first = y - step * (lines - 1) / 2
    const preview = items.map((item, at): SkyPreview => {
      const base = { x: far, y: first + at * step, from: key }
      const dot: SkyStar = item.kind === 'group' ? groupStar(item.group, base)
        : item.kind === 'agent' ? { ...base, key: item.agent.id, r: 3.2, glow: 0, tone: item.agent.bucket }
        : item.kind === 'person' ? { ...base, key: `${key}/${item.seat.id}`, r: 8, glow: 0, tone: 'star', seat: item.seat }
          : { ...base, key: item.branch.key, r: radius(item.branch.counts.agents.agent_count) * .5, glow: glow(item.branch.counts.agents.agent_count) * .85, tone: 'star' }
      stars.push(dot); edges.push(skyCurve(star, dot, true))
      return { ...item, star: dot, word: { x: far + dot.r + 9, y: dot.y, anchor: 'start', width: Math.max(40, width - far - dot.r - 13) } }
    })
    // When the remainder has the only slot, keep the signed count inside that branch even at the largest text scale.
    const compactSize = compact ? Math.max(16, tall - PHONE_MEMBER_GAP) : undefined
    const word = { ...label, y: y + Math.max(star.r * 1.25, 13) + 14 }
    return { ...row, key, y, height: tall, star, word, preview, groups: inside[index].groups, rest: count + hidden > 0
      ? { x: far - 4, y: first + (lines - 1) * step, width: Math.max(40, width - far), count, departments: hidden, compactSize } : null }
  })
  if (!rest) return { focus, children, more: null, edges, stars }
  const last = children.at(-1)?.y ?? top
  const moreY = phone ? Math.max(cursor + unit * 1.2, last + Math.max(62, labelStep + 12))
    : Math.min(bottom, Math.max(cursor + unit * 1.2, last + 72))
  const star: SkyStar = { key: `${branch.key}/more`, x: column, y: moreY, r: 6, glow: 0, from: focus.key, tone: 'more' }
  stars.push(star); edges.push(skyCurve(focus, star, false, true))
  // A direct page counts only visible agents. Overlapping child departments cannot be added to that total.
  const hiddenAgents = direct && !hiddenDepartments ? remainingAgents(direct, seats) : null
  return { focus, children, edges, stars, more: { star, count: hiddenPeople, departments: hiddenDepartments, agents: hiddenAgents, word: { x: column + 16, y: star.y, anchor: 'start', width: Math.max(60, width - column - 24) } } }
}
