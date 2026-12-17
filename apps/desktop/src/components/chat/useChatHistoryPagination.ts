import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { isPendingDelivery } from '@gugu/core/shared/ui/systemNotice'
import { VIRTUOSO_START_INDEX } from './MessageList'
import type { HistoryWindow } from '../../store/chatHistoryWindow'
import { useHistoryPageAnchor } from './useHistoryPageAnchor'
import { afterPaint } from '../../lib/afterPaint'

export function useChatHistoryPagination({ resetKey, messages, enabled, shown, scrollerRef, scrollerGeneration, atBottom, loadOlder, loadNewer, window, onError }: {
  resetKey: string
  messages: readonly Pick<MessageItem, 'id' | 'seq' | 'content_type' | 'sender_user_id' | 'client_message_id'>[]
  enabled: boolean
  /** The conversation is on screen (useMessageListViewport: retained surface shown and the chat area presented). */
  shown: boolean
  /** The list's scroll container, read where it is used (@@@scroller-out-of-closures); the generation changes with it. */
  scrollerRef: RefObject<HTMLElement | null>
  scrollerGeneration: number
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
  const { capture, cancel, isRestoring } = useHistoryPageAnchor({ resetKey, enabled, scrollerRef, scrollerGeneration, window, onError })
  // Every row of the window is one the list hides: no list is mounted for it (ChatAreaPanel shows its empty state).
  const nothingDrawn = messages.length > 0 && messages.every(isPendingDelivery)
  // A failed read-back with nothing drawn is said where the rows would be (MessageLoadFailure: its retry button, retry clock and
  // link-back retry), ❌ "loading" with no read in flight, ❌ "no messages". The window owns it (olderFailed: set when an older
  // page fails, cleared only when one lands — a retry still in flight does not clear it).
  const readBackError = nothingDrawn ? window?.olderFailed ?? null : null
  // A retry asked while the conversation is off screen (the panel's retry clock, the link coming back) does not read: the
  // failure stands, and coming back on screen tries once (below).
  const retryReadBack = useCallback(async () => {
    if (!shown) throw readBackError ?? new Error('Not on screen')
    await loadOlder()
  }, [shown, readBackError, loadOlder])
  // The cursor an automatic fill last asked from (the window's oldest seq). A fill whose page does not move it — rows only changed
  // version — is not asked again from the same place: ❌ judged by the rows array, which changes on any update.
  const cursor = messages.reduce((oldest, row) => row.seq > 0 && row.seq < oldest ? row.seq : oldest, Number.POSITIVE_INFINITY)
  const asked = useRef<{ resetKey: string; cursor: number } | null>(null)
  // The mark lives for one uninterrupted window: any change of conversation or window drops it — also a visit to another chat
  // that never filled. A window opened again for the same chat restarts its view version, so its reset key can repeat the old
  // one; the old mark would then hold back the only fill of a window that has no failure to retry.
  useEffect(() => { asked.current = null }, [resetKey])
  const requestAtEdge = useCallback((edges: 'both' | 'bottom' | 'underfilled') => {
    if (!enabled || window?.loading) return
    // An automatic fill (no scroll asked for it) runs only on screen — one gate for both kinds below — and once per cursor.
    const fill = () => {
      if (!shown || (asked.current?.resetKey === resetKey && asked.current.cursor === cursor)) return false
      asked.current = { resetKey, cursor }
      return true
    }
    // @@@underfilled-edge with no list at all: the page above, with no layout to read and no row to hold.
    if (nothingDrawn) {
      if (edges !== 'bottom' && !atBeginning && !window?.hasNewer && !readBackError && fill()) void loadOlder().catch(() => undefined)
      return
    }
    const scroller = scrollerRef.current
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
    const request = underfilled ? canLoadOlder && !window?.hasNewer && fill() ? loadOlder : undefined
      : canLoadOlder && scroller.scrollTop <= 120 ? loadOlder
      : canLoadNewer && scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 120 ? loadNewer : undefined
    if (request) {
      // An underfilled list shows all it has and still follows the tail: there is no scrolled-to row to hold, and holding the
      // old top row would fight tail following when the page makes the list overflow (the restore never settles, toasts).
      if (!underfilled) capture()
      // A failed fill may be asked again from the same cursor once the rows change.
      void request().catch((error: unknown) => { cancel(); if (underfilled) asked.current = null; if (onError) onError(error); else throw error })
    }
  }, [enabled, shown, resetKey, cursor, scrollerRef, nothingDrawn, readBackError, atBeginning, loadOlder, loadNewer, window?.hasNewer, window?.loading, onError, capture, cancel, isRestoring])
  // The edge check waits for the paint; a re-render in between must not cancel it (see useConversationScrollMemory).
  const requestAtEdgeRef = useRef(requestAtEdge)
  requestAtEdgeRef.current = requestAtEdge
  useEffect(() => {
    const scroller = scrollerRef.current
    if (!enabled || !scroller) return
    // startReached follows the overscanned render range and deduplicates its head.
    // Observe scrolling so an early rejected event cannot consume the physical top.
    // Do not invoke on mount: the initial tail jump has not completed at that point.
    const scrolled = afterPaint(() => requestAtEdgeRef.current('both'))
    scroller.addEventListener('scroll', scrolled.schedule, { passive: true })
    // The list or the viewport changing size (rows mounting, the window getting taller) can leave it underfilled
    // (@@@underfilled-edge) without a scroll. Only that edge: here the tail jump may not have landed, so scrollTop says nothing.
    const sized = afterPaint(() => requestAtEdgeRef.current('underfilled'))
    const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(sized.schedule)
    resized?.observe(scroller)
    if (scroller.firstElementChild) resized?.observe(scroller.firstElementChild)
    return () => { scroller.removeEventListener('scroll', scrolled.schedule); resized?.disconnect(); scrolled.cancel(); sized.cancel() }
  }, [enabled, scrollerRef, scrollerGeneration])
  // A page that came back drawing nothing new changes no size: check again when the window's rows change, and when the
  // conversation comes on screen. A failed or empty page changes no row and moves no cursor: not asked again on its own.
  useEffect(() => {
    if (!enabled || !shown) return
    const settled = afterPaint(() => requestAtEdgeRef.current('underfilled'))
    settled.schedule()
    return settled.cancel
  }, [enabled, shown, scrollerGeneration, messages])
  // @@@6352 The bottom edge is a level, not only a scroll event: a fast scroll often stops outside the
  // threshold and reaches the bottom when the tail rows are measured and the list shrinks — no scroll
  // event follows. Without this the newer page is never requested and the window keeps treating a reader
  // sitting at the bottom as someone reading history.
  // A new scroll container is checked again too: requestAtEdge reads it from a ref, so it keeps its identity.
  useEffect(() => {
    if (atBottom) requestAtEdge('bottom')
  }, [atBottom, requestAtEdge, scrollerGeneration])
  // Back on screen with the read-back failed: one try now, as the panel's own retry would have.
  const wasShown = useRef(shown)
  useEffect(() => {
    const back = shown && !wasShown.current
    wasShown.current = shown
    if (back && enabled && readBackError && !window?.loading) void loadOlder().catch(() => undefined)
  }, [shown, enabled, readBackError, window?.loading, loadOlder])
  return { firstItemIndex: window?.firstItemIndex ?? position.index, readBackError, retryReadBack }
}
