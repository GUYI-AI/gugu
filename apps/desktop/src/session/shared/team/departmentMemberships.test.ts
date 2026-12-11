import { expect, it } from 'vitest'
import { readDepartmentDisplay, readDepartmentUnitIds } from './departmentMemberships'

it('reads distinct department ids without inventing a relationship', () => {
  expect(readDepartmentUnitIds([])).toEqual([])
  expect(readDepartmentUnitIds(['design', 'mobile'])).toEqual(['design', 'mobile'])
  expect(() => readDepartmentUnitIds(['design', 'design'])).toThrow(expect.objectContaining({ name: 'TeamResponseError', field: 'unit_ids' }))
  expect(() => readDepartmentUnitIds(['design', 2])).toThrow(expect.objectContaining({ name: 'TeamResponseError', field: 'unit_ids' }))
})

it('preserves legacy single departments and rejects incomplete multi-department displays', () => {
  const nodes = [{ id: 'eng', parent_id: null, name: '研发部', has_children: true },
    { id: 'mobile', parent_id: 'eng', name: '移动小队', has_children: false },
    { id: 'design', parent_id: null, name: '设计组', has_children: false }]
  const design = { id: 'design', name: '设计组', ancestors: [] }
  expect(readDepartmentDisplay({ unit_id: 'design' }, nodes)).toEqual([design])
  expect(readDepartmentDisplay({ unit_id: null, unit_ids: ['design', 'mobile'] }, nodes)).toEqual([
    { id: 'mobile', name: '移动小队', ancestors: ['研发部'] }, design,
  ])
  expect(readDepartmentDisplay({ unit_id: 'design', unit_ids: ['design', 'unavailable'] }, nodes)).toBeUndefined()
})
