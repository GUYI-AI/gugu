import { z } from 'zod'

// Agents and people share the user id namespace, independent of any DM or session.
export const personKey = (id: string) => 'person:' + id
export const chatKey = (id: string) => 'chat:' + id

// A category is a private collection of references. An entry can be in several collections.
// The directory, not this document, owns its name, avatar, order and continued visibility.
const category = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1).max(40),
  members: z.array(z.string().regex(/^(person|chat):.+$/)),
}).strict()

export type ContactCategory = z.infer<typeof category>

export function readCategories(value: unknown): ContactCategory[] {
  if (value === undefined) return []
  const categories = category.array().parse(value)
  if (new Set(categories.map(item => item.id)).size !== categories.length) throw new Error('Duplicate contact category')
  return categories
}

export type CategoryEdit =
  | { kind: 'create'; id: string; name: string; members: readonly string[] }
  | { kind: 'rename'; id: string; name: string }
  | { kind: 'delete'; id: string }
  | { kind: 'members'; id: string; add: readonly string[]; remove: readonly string[] }

// A settings write may be replayed against a newer version. Apply only the choices the
// person changed, never the complete membership from when the sheet was opened.
export function editCategories(current: ContactCategory[], edit: CategoryEdit): ContactCategory[] {
  const found = current.find(item => item.id === edit.id)
  if ('name' in edit && current.some(item => item !== found && item.name === edit.name.trim())) {
    throw new Error('duplicate_category_name')
  }
  if (edit.kind === 'create') {
    if (found) return current
    return [...current, category.parse({ id: edit.id, name: edit.name, members: [...new Set(edit.members)] })]
  }
  if (!found) throw new Error('Contact category no longer exists')
  if (edit.kind === 'delete') return current.filter(item => item !== found)
  let next: ContactCategory
  if (edit.kind === 'rename') next = { ...found, name: category.shape.name.parse(edit.name) }
  else {
    const members = new Set(found.members)
    for (const id of edit.remove) members.delete(id)
    for (const id of edit.add) members.add(id)
    next = { ...found, members: [...members] }
  }
  return current.map(item => item === found ? next : item)
}

export function categoryRows<P extends { id: string }, G extends { id: string }>(
  item: ContactCategory, people: readonly P[], chats: readonly G[], agents: readonly P[] = [],
) {
  const keys = new Set(item.members)
  return {
    people: people.filter(row => keys.has(personKey(row.id))),
    agents: agents.filter(row => keys.has(personKey(row.id))),
    groups: chats.filter(row => keys.has(chatKey(row.id))),
  }
}
