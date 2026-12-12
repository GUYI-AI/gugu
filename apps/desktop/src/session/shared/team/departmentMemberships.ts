import type { ActiveSeat, Department } from './organization'

export type DepartmentEntry = { node: Department; depth: number; ancestors: string[] }

export function orderedDepartments(nodes: Department[]) {
  const children = new Map<string | null, Department[]>()
  for (const node of nodes) {
    const siblings = children.get(node.parent_id) ?? []
    siblings.push(node)
    children.set(node.parent_id, siblings)
  }
  const entries: DepartmentEntry[] = []
  function walk(parent: string | null, ancestors: string[]) {
    for (const node of children.get(parent) ?? []) {
      entries.push({ node, depth: ancestors.length, ancestors })
      walk(node.id, [...ancestors, node.id])
    }
  }
  walk(null, [])
  return entries
}

export function readDepartmentDisplay({ unit_ids: ids }: Pick<ActiveSeat, 'unit_ids'>, nodes: Department[]) {
  const selected = new Set(ids), byId = new Map(nodes.map(node => [node.id, node.name]))
  const matching = orderedDepartments(nodes).filter(item => selected.has(item.node.id))
  if (matching.length !== ids.length) return undefined
  return matching.map(({ node, ancestors }) => ({ id: node.id, name: node.name, ancestors: ancestors.map(id => byId.get(id)!) }))
}

/** What a tick in the department picker does. The server keeps the authority over every assignment. */
export function departmentMembershipPick(ids: string[], multipleAllowed: boolean, unitId: string | null): 'join' | 'remove' | 'move' | 'blocked' | 'unchanged' {
  if (!multipleAllowed && ids.length <= 1) return (ids[0] ?? null) === unitId ? 'unchanged' : 'move'
  if (unitId === null) return 'unchanged'
  if (ids.includes(unitId)) return 'remove'
  return multipleAllowed ? 'join' : 'blocked'
}
