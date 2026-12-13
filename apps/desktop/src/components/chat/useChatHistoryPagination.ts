import { useCallback, useEffect, useRef, useState } from 'react'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { isPendingDelivery } from '@gugu/core/shared/ui/systemNotice'
import { VIRTUOSO_START_INDEX } from './MessageList'
import type { HistoryWindow } from '../../store/chatHistoryWindow'
import { useHistoryPageAnchor } from './useHistoryPageAnchor'
import { afterPaint } from '../../lib/afterPaint'

export function useChatHistoryPagination({ resetKey, messages, enabled, scroller, atBottom, loadOlder, loadNewer, window, onError }: {
  resetKey: string
  messages: readonly Pick<MessageItem, 'id' | 'seq' | 'content_type' | 'sender_user_id' | 'client_message_id'>[]
  enabled: boolean
  scroller: HTMLElement | null
  /** The viewport's at-bottom level as the list reports it (MessageList onAtBottomChange). */
  atBottom: boolean
  loadOlder: () => Promise<void>
  loadNewer?: () => Promise<void>
  window?: HistoryWindow
  onError?: (error: unknown) => void
}): { firstItemIndex: number; readBackError: Error | null; retryReadBack: () => Promise<void> } {
  const [position, setPosition] = useState<{ resetKey: string; firstId: string | null; index: number }>({
    resetKey, firstId: messages[0]?.id ?? null, index: VIRTUOSO_START_INDEX,
  })
  const firstId = messages[0]?.id ?? null
  // The guard and index must commit together, including retries after a suspended
  // render. An effect commits new rows with old indices; a ref survives abandonment.
  if (position.resetKey !== resetKey) {
    setPosition({ resetKey, firstId: enabled ? firstId : null, index: VIRTUOSO_START_INDEX })
  } else if (enabled && firstId !== position.firstId) {
    const added = position.firstId ? messages.findIndex((message) => message.id === position.firstId) : 0
    setPosition({ resetKey, firstId, index: position.index - Math.max(0, added) })
  }

  // Persisted sequence numbers start at 1. Reaching that message exhausts history.
  const atBeginning = messages.some((message) => message.seq === 1)
  const { capture, cancel, isRestoring } = useHistoryPageAnchor({ resetKey, enabled, scroller, window, onError })
  // Every row of the window is one the list hides: no list is mounted for it (ChatAreaPanel shows its empty state).
  const nothingDrawn = messages.length > 0 && messages.every(isPendingDelivery)
  // A failed read-back with nothing drawn is said where the rows would be (MessageLoadFailure: its retry button, retry clock and
  // link-back retry), ❌ "loading" with no read in flight, ❌ "no messages". It stands for this conversation until a read lands.
  const [readBack, setReadBack] = useState<{ resetKey: string; error: Error } | null>(null)
  const readBackError = readBack?.resetKey === resetKey ? readBack.error : null
  const readBackOlder = useCallback(async () => {
    try { await loadOlder() } catch (error) { setReadBack({ resetKey, error: error instanceof Error ? error : new Error(String(error)) }); throw error }
    setReadBack(null)
  }, [loadOlder, resetKey])
  const requestAtEdge = useCallback((edges: 'both' | 'bottom' | 'underfilled') => {
    if (!enabled || window?.loading) return
    // @@@underfilled-edge with no list at all: the page above, with no layout to read and no row to hold.
    if (nothingDrawn) {
      if (edges !== 'bottom' && !atBeginning && !window?.hasNewer && !readBackError) void readBackOlder().catch(() => undefined)
      return
    }
    if (!scroller) return
    let canLoadOlder = edges !== 'bottom' && !atBeginning
    let canLoadNewer = !!window?.hasNewer && !!loadNewer
    // Tail updates invalidate this callback even when no newer page exists.
    // Decide whether either direction can act before reading layout dimensions.
    if (!canLoadOlder && !canLoadNewer) return
    // 文档流只挂了数据窗口的一段时,本地边缘先由 FlowList 补挂,不能当成数据窗口的翻页边缘。
    // The list's own children, ❌ querySelectorAll(':scope > …'): that walks every row's subtree, and this runs on each scroll
    // event (a sidebar fold re-wraps the transcript and scrolls it in every frame).
    const rows = [...scroller.firstElementChild?.children ?? []].filter((row) => row.hasAttribute('aria-posinset') && row.hasAttribute('aria-setsize'))
    const first = rows[0], last = rows.at(-1)
    canLoadOlder &&= first?.getAttribute('aria-posinset') === '1'
    canLoadNewer &&= !!last && last.getAttribute('aria-posinset') === last.getAttribute('aria-setsize')
    if (!canLoadOlder && !canLoadNewer) return
    // @@@underfilled-edge - A page whose rows the list does not draw (pending-delivery notices, systemNotice) can leave the
    // whole window shorter than the viewport: nothing scrolls, no scroll event comes, and the reader sees a few rows with no
    // way up. Such a window asks for the page above, as at the top, page after page until the list fills or history begins
    // (hidden rows do not count against the window, @@@drawn-window) — while it holds the tail: a window that has let its
    // newest rows go (hasNewer) is not filled further, the reader would land in history they never scrolled to.
    const underfilled = scroller.scrollHeight - scroller.clientHeight <= 80
    if (!underfilled && (edges === 'underfilled' || isRestoring())) return
    // A list kept laid out but not drawn (a retained surface, lib/platform/retainedSurface.ts) is not being read, and its
    // size is not kept current while hidden: it is checked again when it comes back on screen (the IntersectionObserver below).
    if (underfilled && scroller.checkVisibility?.() === false) return
    const request = underfilled ? canLoadOlder && !window?.hasNewer ? loadOlder : undefined
      : canLoadOlder && scroller.scrollTop <= 120 ? loadOlder
      : canLoadNewer && scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 120 ? loadNewer : undefined
    if (request) {
      // An underfilled list shows all it has and still follows the tail: there is no scrolled-to row to hold, and holding the
      // old top row would fight tail following when the page makes the list overflow (the restore never settles, toasts).
      if (!underfilled) capture()
      void request().catch((error: unknown) => { cancel(); if (onError) onError(error); else throw error })
    }
  }, [enabled, scroller, nothingDrawn, readBackError, readBackOlder, atBeginning, loadOlder, loadNewer, window?.hasNewer, window?.loading, onError, capture, cancel, isRestoring])
  // The edge check waits for the paint; a re-render in between must not cancel it (see useConversationScrollMemory).
  const requestAtEdgeRef = useRef(requestAtEdge)
  requestAtEdgeRef.current = requestAtEdge
  useEffect(() => {
    if (!enabled || !scroller) return
    // startReached follows the overscanned render range and deduplicates its head.
    // Observe scrolling so an early rejected event cannot consume the physical top.
    // Do not invoke on mount: the initial tail jump has not completed at that point.
    const scrolled = afterPaint(() => requestAtEdgeRef.current('both'))
    scroller.addEventListener('scroll', scrolled.schedule, { passive: true })
    // The list or the viewport changing size (rows mounting, the window getting taller) can leave it underfilled
    // (@@@underfilled-edge) without a scroll. Only that edge: here the tail jump may not have landed, so scrollTop says nothing.
    // Coming back on screen (a retained surface shown again) is seen by an IntersectionObserver: no size changes then.
    const sized = afterPaint(() => requestAtEdgeRef.current('underfilled'))
    const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(sized.schedule)
    resized?.observe(scroller)
    if (scroller.firstElementChild) resized?.observe(scroller.firstElementChild)
    const shown = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(sized.schedule)
    shown?.observe(scroller)
    return () => { scroller.removeEventListener('scroll', scrolled.schedule); resized?.disconnect(); shown?.disconnect(); scrolled.cancel(); sized.cancel() }
  }, [enabled, scroller])
  // A page that came back drawing nothing new changes no size: check again when the window's rows change. Only then — a
  // failed or empty page changes no row, so it is not asked for again until something does (no retry loop).
  useEffect(() => {
    if (!enabled) return
    const settled = afterPaint(() => requestAtEdgeRef.current('underfilled'))
    settled.schedule()
    return settled.cancel
  }, [enabled, scroller, messages])
  // @@@6352 The bottom edge is a level, not only a scroll event: a fast scroll often stops outside the
  // threshold and reaches the bottom when the tail rows are measured and the list shrinks — no scroll
  // event follows. Without this the newer page is never requested and the window keeps treating a reader
  // sitting at the bottom as someone reading history.
  useEffect(() => {
    if (atBottom) requestAtEdge('bottom')
  }, [atBottom, requestAtEdge])
  return { firstItemIndex: window?.firstItemIndex ?? position.index, readBackError, retryReadBack: readBackOlder }
}
