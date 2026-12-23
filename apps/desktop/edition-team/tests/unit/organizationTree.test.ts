import { expect, it } from 'vitest'
import { ancestorKeys, CARD, departmentSubtree, organizationCards, placeCards, type DirectPeople } from '../../domain/organizationTree'
import type { ActiveSeat, Department, DepartmentCounts } from '../../domain/organization'

const agents = { agent_count: 0, working: 0, waiting: 0, idle: 0 }
const counts = (member_count: number): DepartmentCounts => ({ member_count, agents })
const unit = (id: string, parent_id: string | null, member_count: number, direct_member_count = member_count): Department => ({ id, parent_id, name: id, has_children: direct_member_count !== member_count, member_count, direct_member_count, agents, leader: null })
const people = (total: number, shown = Math.min(total, 8)): DirectPeople => ({ total, agents: total * 3, rows: Array.from({ length: shown }, (_, index) => ({ id: `p${index}`, agents: { ...agents, agent_count: 3 } }) as unknown as ActiveSeat) })
const tree = { nodes: [unit('eng', null, 20, 8), unit('web', 'eng', 9), unit('app', 'eng', 3), unit('empty', null, 0)], total: counts(30), unassigned: counts(2) }
const draw = (open: string[], read: Record<string, DirectPeople> = {}, draftUnder?: string) =>
  organizationCards({ tree, team: 'team', open: new Set(open), people: new Map(Object.entries(read)), draftUnder })
const keys = (cards: ReturnType<typeof draw>) => cards.map(card => card.key)

it('counts every closed department from the tree alone', () => {
  expect(draw([]).map(card => 'children' in card && card.children)).toEqual([3])
  const cards = draw(['root'])
  expect(keys(cards)).toEqual(['root', 'eng', 'empty', 'unassigned'])
  expect(cards.slice(1).map(card => 'children' in card && card.children)).toEqual([8, 0, 2])
  expect(draw(['root'], { eng: people(5) }).find(card => card.key === 'eng')).toMatchObject({ children: 7 })
})

it('shows up to eight cards, and beyond that seven with the rest counted once', () => {
  expect(keys(draw(['root', 'eng'], { eng: people(6) })).filter(key => key.startsWith('eng/'))).toHaveLength(6)
  const many = draw(['root', 'eng'], { eng: people(7) }).filter(card => card.parent === 'eng')
  expect(many).toHaveLength(8)
  expect(many.at(-1)).toMatchObject({ kind: 'more', count: 2, agents: 6, unitId: 'eng' })
  expect(keys(draw(['root', 'eng']))).toContain('eng/pending')
})

it('puts a department being named after its siblings, even under an empty one', () => {
  expect(keys(draw(['root'], {}, 'empty'))).toEqual(['root', 'eng', 'empty', 'empty/draft', 'unassigned'])
})

it('centers a parent on its cards and gives every last card its own line', () => {
  const placed = placeCards(draw(['root', 'eng'], { eng: people(0) })), line = CARD.height + CARD.gap
  expect(placed.get('web')).toEqual({ x: CARD.column * 2, y: 0 })
  expect(placed.get('app')).toEqual({ x: CARD.column * 2, y: line })
  expect(placed.get('eng')).toEqual({ x: CARD.column, y: line / 2 })
  expect(placed.get('unassigned')!.y).toBe(line * 3)
})

it('knows what is under a department and above it', () => {
  expect([...departmentSubtree(tree.nodes, 'eng')]).toEqual(['eng', 'web', 'app'])
  expect(ancestorKeys(tree.nodes, 'web')).toEqual(['root', 'web', 'eng'])
})
