import { useCallback, useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { useBackLayer } from '../../ui/sheetStack'

export type ConversationSelection = ReturnType<typeof useConversationSelection>

/**
 * Multi-select over the conversation list: entered from a row's menu with that row selected; Escape and the phone's back
 * leave it. `listedIds` are the rows on screen: 全选 takes them, and a row that leaves the list (hidden, archived) is no
 * longer selected.
 */
export function useConversationSelection(listedIds: readonly string[]) {
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null)
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])
  const exit = useCallback(() => { setMenu(null); setPicked(null) }, [])
  useBackLayer(exit, picked !== null, 'back')
  const enter = useCallback((chatId: string) => setPicked(new Set([chatId])), [])
  const toggle = useCallback((chatId: string) => setPicked((current) => {
    if (!current) return current
    const next = new Set(current)
    if (!next.delete(chatId)) next.add(chatId)
    return next
  }), [])
  // The list owns one desktop menu, even when the clicked row leaves the mounted window.
  const openMenu = (event: MouseEvent | KeyboardEvent) => {
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-chat-row]') : null
    const id = row?.dataset.chatRow
    if (!row || !id || !listedIds.includes(id)) return
    event.preventDefault()
    event.stopPropagation()
    if ('clientX' in event && (event.clientX || event.clientY)) {
      setMenu({ id, x: event.clientX, y: event.clientY })
    } else {
      const rect = row.getBoundingClientRect()
      setMenu({ id, x: rect.left + 12, y: rect.bottom })
    }
  }
  useEffect(() => { if (menu && !listedIds.includes(menu.id)) closeMenu() }, [menu, listedIds, closeMenu])
  useEffect(() => setPicked((current) => {
    if (!current) return current
    const kept = listedIds.filter((id) => current.has(id))
    return kept.length === current.size ? current : new Set(kept)
  }), [listedIds])
  const selected = useMemo(() => picked ? listedIds.filter((id) => picked.has(id)) : [], [picked, listedIds])
  return {
    active: picked !== null,
    selected,
    menu,
    closeMenu,
    menuHandlers: {
      onContextMenu: openMenu,
      onKeyDown: (event: KeyboardEvent) => {
        if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) openMenu(event)
      },
    },
    has: (chatId: string) => picked?.has(chatId) ?? false,
    enter,
    toggle,
    allSelected: selected.length > 0 && selected.length === listedIds.length,
    clearSelection: () => setPicked(new Set()),
    selectAll: () => setPicked(new Set(listedIds)),
    exit,
  }
}
