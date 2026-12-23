import { useCallback, useMemo, useState } from 'react'
import { useBackLayer } from '../../ui/sheetStack'

export type ConversationSelection = ReturnType<typeof useConversationSelection>

/**
 * Multi-select over the conversation list: entered from a row's menu with that row selected; Escape and the phone's back
 * leave it. `listedIds` are the rows on screen: 全选 takes them, and a row that leaves the list (hidden, archived) is no
 * longer selected.
 */
export function useConversationSelection(listedIds: readonly string[]) {
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null)
  const exit = useCallback(() => setPicked(null), [])
  useBackLayer(exit, picked !== null, 'back')
  const enter = useCallback((chatId: string) => setPicked(new Set([chatId])), [])
  const toggle = useCallback((chatId: string) => setPicked((current) => {
    if (!current) return current
    const next = new Set(current)
    if (!next.delete(chatId)) next.add(chatId)
    return next
  }), [])
  const selected = useMemo(() => picked ? listedIds.filter((id) => picked.has(id)) : [], [picked, listedIds])
  return {
    active: picked !== null,
    selected,
    has: (chatId: string) => picked?.has(chatId) ?? false,
    enter,
    toggle,
    selectAll: () => setPicked(new Set(listedIds)),
    exit,
  }
}
