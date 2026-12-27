import type { ReactNode } from 'react'
import { rankPickMatches } from '@/lib/pick/rankMatches'
import type { AvatarProps } from '@/components/Avatar'

/** One thing to pick: a conversation, a topic, a person, a task. The lists (lib/pick/sources) make them in the order they stand in. */
export interface PickItem {
  id: string
  name: string
  /** Break equally good contact matches by last DM activity, never by empty chat creation. */
  recentAt?: number
  /** Other names a search finds it by. */
  also?: readonly (string | null | undefined)[]
  face: (size?: AvatarProps['size']) => ReactNode
  /** What its row leads with where it stands, when that is not the face that names it elsewhere. */
  lead?: (size?: AvatarProps['size']) => ReactNode
  /** After the name: the other device, 「项目」. */
  badge?: ReactNode
  /** On the right: 「6 人」. */
  trailing?: ReactNode
  /** A second line, where it does not stand under its group: that group's name, why a search found it. */
  hint?: ReactNode
  /** The group a topic belongs to. */
  parentId?: string
  /** A topic never folded away. */
  unread?: boolean
  /** What it is, when another list holds the same one under another id (my agent: its task, its private chat, its contact). */
  sameAs?: string
}

export interface PickSection<T extends PickItem> {
  id: string
  title?: string
  items: readonly T[]
  /** How many rows are drawn before 「还有更多」. */
  show?: number
  /** Its own search found these, in its own order: not matched again. */
  recalled?: boolean
}

export interface PickedSection<T extends PickItem> {
  id: string
  title?: string
  rows: { item: T; topics: T[]; more: number }[]
  more: number
}

/** How many topics stand under their group before 「更多话题」 (owner 2026-09-20). */
export const TOPICS_SHOWN = 3

/**
 * @@@pick-sections What a pick draws, for every pick: each section's matches, best first; one thing once, in the first
 * section that has it; with nothing typed, a topic under its group. `expanded`: the sections and groups opened in full.
 */
export function pickSections<T extends PickItem>(sections: readonly PickSection<T>[], query = '', expanded: ReadonlySet<string> = new Set()): PickedSection<T>[] {
  const typed = query.trim() !== ''
  const taken = new Set<string>()
  const key = (item: T) => item.sameAs ?? item.id
  return sections.flatMap(({ id, title, items, show = Infinity, recalled }) => {
    const found = (recalled ? items : rankPickMatches(items, query, (item) => [item.name, ...(item.also ?? [])], { recentAt: (item) => item.recentAt ?? 0 })).filter((item) => !taken.has(key(item)))
    for (const item of found) taken.add(key(item))
    const ids = new Set(found.map((item) => item.id))
    const under = Map.groupBy(found, (item) => (!typed && item.parentId && ids.has(item.parentId) ? item.parentId : null))
    const rows = (under.get(null) ?? []).map((item) => {
      const all = under.get(item.id) ?? []
      const topics = expanded.has(item.id) ? all : all.filter((topic, index) => index < TOPICS_SHOWN || topic.unread)
      return { item, topics, more: all.length - topics.length }
    })
    const shown = expanded.has(id) ? rows : rows.slice(0, show)
    return rows.length ? [{ id, title, rows: shown, more: rows.length - shown.length }] : []
  })
}
