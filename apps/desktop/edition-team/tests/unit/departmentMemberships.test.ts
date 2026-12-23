import { expect, it } from 'vitest'
import { departmentMembershipPick, readDepartmentDisplay } from '../../domain/departmentMemberships'

it('lists every department in tree order, and nothing when one of them is not readable', () => {
  const unit = { has_children: false, member_count: 0, direct_member_count: 0, agents: { agent_count: 0, working: 0, waiting: 0, idle: 0 }, leader: null }
  const nodes = [{ ...unit, id: 'eng', parent_id: null, name: '研发部', has_children: true }, { ...unit, id: 'mobile', parent_id: 'eng', name: '移动小队' },
    { ...unit, id: 'design', parent_id: null, name: '设计组' }]
  expect(readDepartmentDisplay({ unit_ids: [] }, nodes)).toEqual([])
  expect(readDepartmentDisplay({ unit_ids: ['design', 'mobile'] }, nodes)).toEqual([
    { id: 'mobile', name: '移动小队', ancestors: ['研发部'] }, { id: 'design', name: '设计组', ancestors: [] },
  ])
  expect(readDepartmentDisplay({ unit_ids: ['design', 'unavailable'] }, nodes)).toBeUndefined()
})

it('joins and leaves while several departments are allowed; afterwards only leaves or moves', () => {
  expect(departmentMembershipPick(['a'], true, 'b')).toBe('join')
  expect(departmentMembershipPick(['a'], true, 'a')).toBe('remove')
  expect(departmentMembershipPick(['a', 'b'], false, 'a')).toBe('remove')
  expect(departmentMembershipPick(['a', 'b'], false, 'c')).toBe('blocked')
  expect(departmentMembershipPick(['a'], false, 'b')).toBe('move')
  expect(departmentMembershipPick(['a'], false, null)).toBe('move')
  expect(departmentMembershipPick(['a'], false, 'a')).toBe('unchanged')
})
