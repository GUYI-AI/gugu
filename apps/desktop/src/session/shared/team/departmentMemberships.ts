import { TeamResponseError } from './errors'
import { list, text } from './readers'
import type { ActiveSeat, Department } from './organization'

export type DepartmentEntry = { node: Department; depth: number; ancestors: string[] }

export function readDepartmentUnitIds(value: unknown): string[] {
  const ids = list(value, 'unit_ids').map(id => text(id, 'unit_ids'))
  if (new Set(ids).size !== ids.length) throw new TeamResponseError('unit_ids')
  return ids
}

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

export function rosterDepartmentIds(member: Pick<ActiveSeat, 'unit_id' | 'unit_ids'>) {
  return member.unit_ids ?? (member.unit_id === null ? [] : [member.unit_id])
}

export function readDepartmentDisplay(member: Pick<ActiveSeat, 'unit_id' | 'unit_ids'>, nodes: Department[]) {
  const ids = rosterDepartmentIds(member)
  if (!ids.length) return []
  const selected = new Set(ids), byId = new Map(nodes.map(node => [node.id, node.name]))
  const matching = orderedDepartments(nodes).filter(item => selected.has(item.node.id))
  if (matching.length !== ids.length) return undefined
  return matching.map(({ node, ancestors }) => ({ id: node.id, name: node.name, ancestors: ancestors.map(id => byId.get(id)!) }))
}

