import { expect, it } from 'vitest'
import { SKY_WORD, skyBranches, skyDepartment, skyOverview, skyRay, skyRows, type SkyWord } from '../../domain/organizationSky'
import type { ActiveSeat, Department, DepartmentCounts } from '../../domain/organization'

const agents = { agent_count: 10, working: 1, waiting: 0, idle: 9 }
const counts = (member_count: number): DepartmentCounts => ({ member_count, agents })
const unit = (id: string, parent_id: string | null, member_count: number, direct_member_count = member_count): Department => ({ id, parent_id, name: id, has_children: false, member_count, direct_member_count, agents, leader: null })
const seat = (id: string) => ({ id, name: id, agents }) as unknown as ActiveSeat
const people = (total: number) => ({ agents: 0, total, rows: Array.from({ length: Math.min(8, total) }, (_, index) => seat(`p${index}`)) })
const desktop = { width: 932, height: 660, phone: false }, phone = { width: 390, height: 576, phone: true }

const box = (word: SkyWord, line: number) => {
  const left = word.anchor === 'start' ? word.x : word.anchor === 'end' ? word.x - word.width : word.x - word.width / 2
  return { left, right: left + word.width, top: word.y - 12, bottom: word.y - 12 + line }
}
it.each([['desktop', desktop, SKY_WORD.desktop.line], ['phone', phone, SKY_WORD.phone.line]] as const)('names thirteen uneven departments on the %s without covering one another', (_name, size, line) => {
  const sizes = [2431, 1190, 1080, 954, 864, 754, 749, 656, 607, 558, 448, 303]
  const sky = skyOverview(skyBranches({ nodes: sizes.map((size, index) => unit(`d${index}`, null, size)), unassigned: counts(40) }, 'none'), size)
  expect(sky.sectors.map(sector => sector.word !== null)).toEqual(Array(13).fill(true))
  const boxes = sky.sectors.map(sector => box(sector.word!, line))
  for (const [index, a] of boxes.entries()) {
    expect(a.left).toBeGreaterThanOrEqual(0); expect(a.right).toBeLessThanOrEqual(size.width); expect(a.top).toBeGreaterThanOrEqual(0); expect(a.bottom).toBeLessThanOrEqual(size.height)
    for (const b of boxes.slice(index + 1)) expect(a.left < b.right && b.left < a.right && a.top < b.bottom - .01 && b.top < a.bottom - .01).toBe(false)
  }
})

it('leaves the smallest departments unnamed when a side is full, and still gives them their slice', () => {
  const sky = skyOverview(skyBranches({ nodes: Array.from({ length: 60 }, (_, index) => unit(`d${index}`, null, 100 - index)), unassigned: counts(0) }, 'none'), desktop)
  expect(sky.sectors).toHaveLength(60)
  expect(sky.sectors.slice(0, 15).every(sector => sector.word)).toBe(true)
  const unnamed = sky.sectors.filter(sector => !sector.word)
  expect(unnamed.length).toBeGreaterThan(0)
  expect(unnamed.every(sector => sector.area.startsWith('M'))).toBe(true)
})

it('puts the biggest first and whoever is in no department last, and counts who is in a department itself', () => {
  const branches = skyBranches({ nodes: [unit('small', null, 3), unit('big', null, 9, 1), unit('inner', 'big', 4), unit('both', 'big', 6)], unassigned: counts(20) }, 'none')
  expect(branches.map(branch => branch.key)).toEqual(['big', 'small', 'unassigned'])
  expect(branches[0].children.map(branch => branch.key)).toEqual(['both', 'inner'])
  expect(branches[0].direct).toBe(1)
  expect(branches[1].direct).toBe(3)
})

it('shows seven rows at most, always leaving a place for people beside many departments', () => {
  const [branch] = skyBranches({ nodes: [unit('a', null, 90, 45), ...Array.from({ length: 9 }, (_, index) => unit(`c${index}`, 'a', 5))], unassigned: counts(0) }, 'none')
  expect(skyRows(branch, 0)).toMatchObject({ departments: { length: 6 }, room: 0 })
  expect(skyRows(branch, 45)).toMatchObject({ departments: { length: 5 }, room: 1 })
  const scene = skyDepartment(branch, desktop, people(45), new Map([['c0', people(5)]]), new Map([['p0', { rows: [{ id: 'x', name: 'x', avatar: null, bucket: 'working' }], total: 10 }]]))
  expect(scene.children.map(child => child.key)).toEqual(['c0', 'c1', 'c2', 'c3', 'c4', 'a/p0'])
  expect(scene.more).toMatchObject({ count: 44, departments: 4 })
  expect(scene.children[0].rest!.count + scene.children[0].preview.length).toBe(5)
  expect(scene.children.at(-1)).toMatchObject({ preview: [{ kind: 'agent' }], rest: { count: 9 } })
  const early = skyDepartment(branch, desktop, people(45), new Map(), new Map())
  expect(early.children.map(child => child.y)).toEqual(scene.children.map(child => child.y))
  expect(early.children[0].rest!.count).toBe(scene.children[0].rest!.count)
  const ys = scene.children.map(child => child.y)
  expect(ys).toEqual([...ys].sort((a, b) => a - b)); expect(scene.more!.star.y).toBeLessThan(desktop.height)
})

it('keeps the seeded radial positions across different database keys and trims rays to the cores', () => {
  const map = (id: string) => skyOverview(skyBranches({ nodes: [{ ...unit(id, null, 2431), name: '研发部' }], unassigned: counts(0) }, 'none'), desktop)
  const original = map('original'), another = map('another')
  expect(original.center).toEqual({ x: 466, y: 334, r: 260 })
  expect(original.sectors[0].dots).toHaveLength(8)
  expect(original.stars.map(({ x, y, r }) => [x, y, r])).toEqual(another.stars.map(({ x, y, r }) => [x, y, r]))
  const { from, to } = original.sectors[0].dots[0], ray = skyRay({ from, to })!
  expect(Math.hypot(ray.x1 - from.x, ray.y1 - from.y)).toBeCloseTo(from.r * 1.15 + 1.5)
  expect(skyRay({ from, to: from })).toBeNull()
})

it('uses only the direct page for remaining visible agents', () => {
  const [branch] = skyBranches({ nodes: [unit('design', null, 76)], unassigned: counts(0) }, 'none')
  const direct = { ...people(76), agents: 100 }
  direct.rows[0].department_agents = { ...agents, agent_count: 4, idle: 3 }
  direct.rows[1].agents = 'thousands'
  expect(skyDepartment(branch, desktop, direct, new Map(), new Map()).more).toMatchObject({ count: 70, agents: 56 })
})

it('keeps wrapped phone previews in their own branch and accounts for everyone in the overflow', () => {
  const children = ['a', 'b', 'c'].map(id => unit(id, 'parent', 6))
  const [parent] = skyBranches({ nodes: [unit('parent', null, 18, 0), ...children], unassigned: counts(0) }, 'none')
  const members = new Map(children.map(child => [child.id, people(6)]))
  for (const child of skyDepartment(parent, phone, people(0), members, new Map()).children) {
    expect(child.preview.length).toBeGreaterThan(0)
    expect(child.rest).not.toBeNull()
    expect(child.preview.length + child.rest!.count).toBe(6)
    expect(child.preview[0].star.y - 24).toBeGreaterThanOrEqual(child.y - child.height / 2)
    expect(child.rest!.y - child.preview.at(-1)!.star.y).toBeGreaterThan(48)
  }
  expect(skyDepartment(parent, desktop, people(0), members, new Map()).children[0].preview).toHaveLength(6)
})

it('uses the tallest measured member for both phone spacing and overflow, even when that member moves into the remainder', () => {
  const [parent] = skyBranches({ nodes: [unit('parent', null, 4, 0), unit('child', 'parent', 4)], unassigned: counts(0) }, 'none')
  const members = new Map([['child', people(4)]])
  const at = (height: number) => skyDepartment(parent, { ...phone, height }, people(0), members, new Map(), new Map(), new Map([['p2', 64]])).children[0]
  const roomy = at(296)
  expect(roomy.preview).toHaveLength(4)
  expect(roomy.preview[2].star.y - roomy.preview[1].star.y).toBe(70)
  const short = at(206)
  expect(short.preview).toHaveLength(1)
  expect(short.rest?.count).toBe(3)
  expect(short.rest!.y - short.preview[0].star.y).toBe(70)
})
