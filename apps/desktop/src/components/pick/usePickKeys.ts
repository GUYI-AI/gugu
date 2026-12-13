import { useState, type KeyboardEvent } from 'react'
import { isImeComposing } from '@/lib/ime'
import type { PickedSection, PickItem } from '@/lib/pick/pickSections'
import { useRevealSelected } from '@renderer/features/global-search/search-panel-parts'

/** Up, Down and Enter from the search field, over the rows as drawn: `active` is the row they are on, the first one while `first`. */
export function usePickKeys(sections: readonly PickedSection<PickItem>[], query: string, first: boolean) {
  const [list, setList] = useState<HTMLElement | null>(null)
  const [selection, setSelection] = useState<{ query: string; id: string } | null>(null)
  // Drop the previous cursor even if a later search restores the same query and rows.
  if (selection && selection.query !== query) setSelection(null)
  const setActive = (id: string | null) => setSelection(id === null ? null : { query, id })
  const ids = sections.flatMap((section) => section.rows.flatMap(({ item, topics }) => [item.id, ...topics.map((topic) => topic.id)]))
  const active = selection && ids.includes(selection.id) ? selection.id : first ? ids[0] : undefined
  useRevealSelected(list, active)
  const onKeyDown = (event: KeyboardEvent) => {
    if (!list || isImeComposing(event) || !['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return
    const rows = [...list.querySelectorAll<HTMLElement>('[data-pick-row]')]
    const index = rows.findIndex((row) => row.dataset.pickRow === active)
    event.preventDefault()
    if (event.key === 'Enter') rows[index]?.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: event.metaKey, ctrlKey: event.ctrlKey }))
    else setActive(rows[Math.min(rows.length - 1, Math.max(0, index + (event.key === 'ArrowDown' ? 1 : -1)))]?.dataset.pickRow ?? null)
  }
  return { active, setActive, setList, onKeyDown }
}
