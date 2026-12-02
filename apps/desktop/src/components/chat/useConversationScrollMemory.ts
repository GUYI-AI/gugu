import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type RefObject } from 'react'
import { rendererLogger } from '../../lib/log'
import { restoreLanding } from '../../lib/listLanding'
import type { FlowListHandle, ListLanding } from '../../lib/flowList'
import { clearViewState, readViewState, showConversation, writeViewState, type ViewPanel } from '../../lib/viewStateTable'
import type { UnreadLocatorCommit } from '../../lib/chatUnreadLocatorWindow'
import { afterPaint } from '../../lib/afterPaint'

const log = rendererLogger('conversation-scroll')

type ConversationViewportPosition =
  | { atBottom: true }
  | { atBottom: false; messageId: string; offset: number }

// Where each viewport of a conversation was read to, per account, in the view-state table (panel `reading:<viewport>`): it
// survives a remount, switching away and a restart. Written on scroll, so an unchanged position is not written again.
type Reading = { position: ConversationViewportPosition }
const readingOf = (positionKey: string): ViewPanel => {
  const [viewportKey, chatId] = JSON.parse(positionKey) as [string, string]
  return { conversation: chatId, panel: `reading:${viewportKey}` }
}
const positions = {
  get: (positionKey: string) => readViewState<Reading>(readingOf(positionKey)).position,
  set: (positionKey: string, position: ConversationViewportPosition) => {
    const panel = readingOf(positionKey)
    if (JSON.stringify(readViewState<Reading>(panel).position) !== JSON.stringify(position)) writeViewState<Reading>(panel, { position })
  },
  delete: (positionKey: string) => clearViewState(readingOf(positionKey)),
}

interface ViewportRowGeometry {
  id: string
  top: number
  bottom: number
}

function isConversationViewportAtBottom(
  viewport: { scrollHeight: number; scrollTop: number; clientHeight: number },
  threshold: number,
): boolean {
  return viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= threshold
}

function selectConversationViewportAnchor(
  viewport: { top: number; bottom: number },
  rows: ReadonlyArray<ViewportRowGeometry>,
): { messageId: string; offset: number } | null {
  const row = rows.find((candidate) => candidate.bottom > viewport.top && candidate.top < viewport.bottom)
  return row ? { messageId: row.id, offset: row.top - viewport.top } : null
}

function resolveConversationRestoreLocation(
  position: ConversationViewportPosition,
  messageIds: ReadonlyArray<string>,
): { index: number; offset: number } | null {
  if (position.atBottom) return null
  const dataIndex = messageIds.indexOf(position.messageId)
  if (dataIndex < 0) return null
  return { index: dataIndex, offset: -position.offset }
}

interface UseConversationScrollMemoryOptions {
  listRef: RefObject<FlowListHandle | null>
  chatId: string | null
  viewportKey: string
  // One per opening: a phone reopening the same conversation (openNonce) replays the saved anchor like any other opening;
  // an opening with new unread lands at the latest instead (discardSaved, #6530). Replaces #461's "reopen at LAST".
  activationKey: string
  enabled: boolean
  messageIds: ReadonlyArray<string>
  isAtBottomRef: RefObject<boolean>
  setFollowingTail: (following: boolean) => void
  loadMessageAnchor?: (messageId: string, commit?: UnreadLocatorCommit) => Promise<void>
  discardSaved?: boolean // @@@6530 因为有新消息才点开的这一次停在最新处,不回上次读到一半的位置(微信同款)
  /** 这次打开落在这条消息上(话题里第一条叫到你的),走和「回到上次位置」同一条恢复路:列表藏着等它就位,不先在最新处露一帧。 */
  landOn?: string | null
}

const RESTORE_TIMEOUT_MS = 5_000
const RESTORE_STABLE_FRAMES = 3
const RESTORE_OFFSET_TOLERANCE = 1
const AT_BOTTOM_THRESHOLD = 80
// A revealed message lands this far down the viewport (its top edge), so it reads as "here", not glued to the top.
const REVEAL_VIEWPORT_FRACTION = 0.35
// The scroller does not exist yet when a conversation opens onto a message, so this one is a fixed distance.
const LAND_ON_OFFSET = 120

type RestoreDeadline = { activationKey: string; expiresAt: number }
type SavedMessagePosition = Extract<ConversationViewportPosition, { atBottom: false }>
type PendingReveal = {
  chatId: string
  messageId: string
  commit?: UnreadLocatorCommit
  resolve: () => void
  reject: (error: Error) => void
}

function initializeReadingPosition(
  positionKey: string,
  chatId: string | null,
  landOn: string | null | undefined,
  discardSaved: boolean | undefined,
) {
  if (landOn && chatId) positions.set(positionKey, { atBottom: false, messageId: landOn, offset: LAND_ON_OFFSET })
  else if (discardSaved && chatId) positions.delete(positionKey)
}

interface RestoreSavedReadingOptions extends Pick<UseConversationScrollMemoryOptions,
  'activationKey' | 'chatId' | 'enabled' | 'listRef' | 'isAtBottomRef' | 'messageIds' | 'setFollowingTail' | 'loadMessageAnchor'
> {
  scrollerEl: HTMLElement | null
  scrollerRef: RefObject<HTMLElement | null>
  forgetSavedPosition: () => void
  settleReveal: (messageId: string, error?: Error) => void
  revealRequest: number
  positionKey: string
  completedActivationRef: RefObject<string | null>
  restoreDeadlineRef: RefObject<RestoreDeadline | null>
  requestedAnchorRef: RefObject<string | null>
  revealRef: RefObject<PendingReveal | null>
  lastActivationRef: RefObject<string | null>
  restoringActivationRef: RefObject<string | null>
  restoreEnded: () => void
}

function waitForRestoreAnchor({
  activationKey, chatId, position, deadline, loadMessageAnchor, requestedAnchorRef, revealRef,
  lastActivationRef, settleReveal, forgetSavedPosition, abandon,
}: Pick<RestoreSavedReadingOptions,
  'activationKey' | 'loadMessageAnchor' | 'requestedAnchorRef' | 'revealRef' | 'lastActivationRef'
  | 'settleReveal' | 'forgetSavedPosition'
> & {
  chatId: string
  position: SavedMessagePosition
  deadline: RestoreDeadline
  abandon: (reason: string) => void
}) {
  if (loadMessageAnchor && requestedAnchorRef.current !== activationKey) {
    requestedAnchorRef.current = activationKey
    const commit = revealRef.current?.commit
    const loading = commit ? loadMessageAnchor(position.messageId, commit) : loadMessageAnchor(position.messageId)
    void loading.catch((error: unknown) => {
      if (lastActivationRef.current !== activationKey) return
      log.error({ chatId, messageId: position.messageId, error }, 'loading saved message anchor failed')
      settleReveal(position.messageId, error instanceof Error ? error : new Error(String(error)))
      forgetSavedPosition() // ends the restore: the list hidden while it waits for the anchor (openLocation() === null) shows again
    })
  }
  const timeout = window.setTimeout(() => abandon('is not in the loaded window'), Math.max(0, deadline.expiresAt - performance.now()))
  return () => window.clearTimeout(timeout)
}

function reconcileRestoredAnchor({
  activationKey, position, deadline, scroller, location, listRef, isAtBottomRef, setFollowingTail,
  restoringActivationRef, completedActivationRef, restoreDeadlineRef, restoreEnded, settleReveal, abandon,
}: Pick<RestoreSavedReadingOptions,
  'activationKey' | 'listRef' | 'isAtBottomRef' | 'setFollowingTail' | 'restoringActivationRef'
  | 'completedActivationRef' | 'restoreDeadlineRef' | 'restoreEnded' | 'settleReveal'
> & {
  position: SavedMessagePosition
  deadline: RestoreDeadline
  scroller: HTMLElement
  location: { index: number; offset: number }
  abandon: (reason: string) => void
}) {
  restoringActivationRef.current = activationKey
  isAtBottomRef.current = false
  setFollowingTail(false)

  let frame = 0
  let stableFrames = 0
  const mountedRow = () => Array.from(scroller.querySelectorAll<HTMLElement>('[data-msg-id]'))
    .find((candidate) => candidate.dataset.msgId === position.messageId)
  const finish = () => {
    completedActivationRef.current = activationKey
    restoringActivationRef.current = null
    restoreDeadlineRef.current = null
    restoreEnded()
    settleReveal(position.messageId)
  }
  const settle = (now: number) => {
    if (restoringActivationRef.current !== activationKey) return
    // @@@6595 列表挂载时在第一次绘制之前就落在这一行(openLocation;锚点后载进来时整列表重挂),这里只核对偏移。
    const row = mountedRow()
    if (row) {
      const actualOffset = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top
      const delta = actualOffset - position.offset
      const destination = Math.max(0, Math.min(scroller.scrollHeight - scroller.clientHeight, scroller.scrollTop + delta))
      if (Math.abs(destination - scroller.scrollTop) <= RESTORE_OFFSET_TOLERANCE) {
        stableFrames += 1
        if (stableFrames >= RESTORE_STABLE_FRAMES) {
          finish()
          return
        }
      } else {
        stableFrames = 0
        scroller.scrollTop = destination
      }
    }

    if (now >= deadline.expiresAt) {
      restoringActivationRef.current = null
      abandon('did not settle')
      return
    }
    frame = requestAnimationFrame(settle)
  }
  // The restore holds the row against late layout, never against the reader: their own input ends it where they are
  // (as in useHistoryPageAnchor). Without this a wheel is undone every frame until the row has been still for three.
  const yieldToReader = () => {
    if (restoringActivationRef.current !== activationKey) return
    cancelAnimationFrame(frame)
    finish()
  }
  const inputs = ['wheel', 'touchstart', 'pointerdown'] as const
  for (const type of inputs) scroller.addEventListener(type, yieldToReader, { passive: true })
  // 已加载但尚未挂载的行也沿同一个 FlowList 句柄补挂;不为恢复再维护一份切片或位置。
  if (!mountedRow()) listRef.current?.scrollToIndex({ index: location.index, align: 'start', offset: location.offset })
  // An already loaded target also moves before paint; a window replacement uses openLocation above.
  settle(performance.now())
  return () => {
    cancelAnimationFrame(frame)
    for (const type of inputs) scroller.removeEventListener(type, yieldToReader)
    if (restoringActivationRef.current === activationKey) restoringActivationRef.current = null
  }
}

function useRestoreSavedReadingPosition({
  activationKey, chatId, enabled, listRef, isAtBottomRef, messageIds, scrollerEl, scrollerRef, setFollowingTail,
  loadMessageAnchor, forgetSavedPosition, settleReveal, revealRequest, positionKey, completedActivationRef,
  restoreDeadlineRef, requestedAnchorRef, revealRef, lastActivationRef, restoringActivationRef, restoreEnded,
}: RestoreSavedReadingOptions) {
  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    if (!chatId || !enabled || !scroller || completedActivationRef.current === activationKey) return
    const position = positions.get(positionKey)
    if (!position || position.atBottom) return
    const deadline = restoreDeadlineRef.current?.activationKey === activationKey
      ? restoreDeadlineRef.current
      : { activationKey, expiresAt: performance.now() + RESTORE_TIMEOUT_MS }
    restoreDeadlineRef.current = deadline
    const abandon = (reason: string) => {
      console.error(`[conversation-scroll] saved message anchor ${reason}`, { chatId, messageId: position.messageId })
      settleReveal(position.messageId, new Error(`The message ${reason}`))
      positions.delete(positionKey)
      if (restoreDeadlineRef.current?.activationKey === activationKey) restoreDeadlineRef.current = null
      restoreEnded() // 列表可能正按 openLocation() === null 藏着等锚点;放弃了就重算一次,露出最新处
    }
    const location = resolveConversationRestoreLocation(position, messageIds)
    if (!location) {
      return waitForRestoreAnchor({
        activationKey, chatId, position, deadline, loadMessageAnchor, requestedAnchorRef, revealRef,
        lastActivationRef, settleReveal, forgetSavedPosition, abandon,
      })
    }

    return reconcileRestoredAnchor({
      activationKey, position, deadline, scroller, location, listRef, isAtBottomRef, setFollowingTail,
      restoringActivationRef, completedActivationRef, restoreDeadlineRef, restoreEnded, settleReveal, abandon,
    })
  }, [
    activationKey, chatId, enabled, listRef, isAtBottomRef, messageIds, scrollerEl, setFollowingTail, loadMessageAnchor,
    forgetSavedPosition, settleReveal, revealRequest, positionKey, scrollerRef, completedActivationRef, restoreDeadlineRef,
    requestedAnchorRef, revealRef, lastActivationRef, restoringActivationRef, restoreEnded,
  ])
}

interface ReadingViewportOwner {
  chatId: string
  key: string
  element: HTMLElement
  captureEnabled: boolean
}

function captureReadingPosition(owner: ReadingViewportOwner) {
  // Hidden (a retained tab behind another): nothing to read, and hiding is not leaving — what was saved stays.
  if (!owner.captureEnabled) return
  if (owner.element.scrollHeight <= 0 || owner.element.clientHeight <= 0) return
  if (isConversationViewportAtBottom(owner.element, AT_BOTTOM_THRESHOLD)) {
    positions.set(owner.key, { atBottom: true })
    return
  }

  const viewportRect = owner.element.getBoundingClientRect()
  const elements = Array.from(owner.element.querySelectorAll<HTMLElement>('[data-msg-id]'))
  const retained = elements.filter((row) => row.getAttribute('aria-posinset') !== '1')
  const rows = (retained.some((row) => row.getBoundingClientRect().bottom > viewportRect.top && row.getBoundingClientRect().top < viewportRect.bottom) ? retained : elements)
    .flatMap((row) => row.dataset.msgId
      ? [{ id: row.dataset.msgId, top: row.getBoundingClientRect().top, bottom: row.getBoundingClientRect().bottom }]
      : [])
  const anchor = selectConversationViewportAnchor(viewportRect, rows)
  if (!anchor) return
  positions.set(owner.key, { atBottom: false, ...anchor })
}

function useCaptureReadingPosition(
  scrollerEl: HTMLElement | null,
  scrollerRef: RefObject<HTMLElement | null>,
  scrollerOwnerRef: RefObject<ReadingViewportOwner | null>,
  isPreservingPosition: () => boolean,
) {
  // The read waits for the paint and records whoever owns the viewport then (nobody once the scroller has left), so a
  // re-subscription in between (the ref callback changes when tail following is withdrawn) leaves it pending.
  const preservingRef = useRef(isPreservingPosition)
  preservingRef.current = isPreservingPosition
  useEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller) return
    const remember = afterPaint(() => {
      const owner = scrollerOwnerRef.current
      if (owner && !preservingRef.current()) captureReadingPosition(owner)
    })
    scroller.addEventListener('scroll', remember.schedule, { passive: true })
    return () => scroller.removeEventListener('scroll', remember.schedule)
  }, [scrollerEl, scrollerRef, scrollerOwnerRef])
}

function useSavedReadingPositionControls({
  activationKey, chatId, enabled, messageIds, isAtBottomRef, setFollowingTail, positionKey,
  completedActivationRef, restoreDeadlineRef, restoringActivationRef, restoreEnds, restoreEnded,
}: Pick<RestoreSavedReadingOptions,
  'activationKey' | 'chatId' | 'enabled' | 'messageIds' | 'isAtBottomRef' | 'setFollowingTail' | 'positionKey'
  | 'completedActivationRef' | 'restoreDeadlineRef' | 'restoringActivationRef' | 'restoreEnded'
> & { restoreEnds: number }) {
  const hasSavedOffBottomPosition = useCallback(() => {
    if (!chatId) return false
    const position = positions.get(positionKey)
    return !!position && !position.atBottom
  }, [chatId, positionKey])

  const isPreservingPosition = useCallback(() => (
    completedActivationRef.current !== activationKey && hasSavedOffBottomPosition()
  // eslint-disable-next-line react-hooks/exhaustive-deps -- restoreEnds is the gate opening (@@@restore-ends)
  ), [activationKey, completedActivationRef, hasSavedOffBottomPosition, restoreEnds])

  const openLocation = useCallback(() => {
    const position = chatId && enabled && completedActivationRef.current !== activationKey ? positions.get(positionKey) : undefined
    return restoreLanding(position && !position.atBottom ? position : null, messageIds)
  }, [activationKey, chatId, completedActivationRef, enabled, messageIds, positionKey])

  const prepareForSavedPosition = useCallback(() => {
    if (!hasSavedOffBottomPosition()) return false
    isAtBottomRef.current = false
    setFollowingTail(false)
    return true
  }, [hasSavedOffBottomPosition, isAtBottomRef, setFollowingTail])

  const forgetSavedPosition = useCallback(() => {
    if (chatId) positions.delete(positionKey)
    const ending = completedActivationRef.current !== activationKey
    completedActivationRef.current = activationKey
    restoringActivationRef.current = null
    restoreDeadlineRef.current = null
    if (ending) restoreEnded() // every pin to the bottom forgets; only the first one ends this opening's restore
  }, [activationKey, chatId, completedActivationRef, positionKey, restoreDeadlineRef, restoreEnded, restoringActivationRef])

  return { hasSavedOffBottomPosition, isPreservingPosition, openLocation, prepareForSavedPosition, forgetSavedPosition }
}

function useMessageRevealState() {
  // A requested message follows the restore path. Its promise settles when the row reaches its position or the
  // restore fails or is interrupted.
  const revealRef = useRef<PendingReveal | null>(null)
  const [revealRequest, setRevealRequest] = useState(0)
  const settleReveal = useCallback((messageId: string, error?: Error) => {
    const reveal = revealRef.current
    if (!reveal || reveal.messageId !== messageId) return
    revealRef.current = null
    if (error) reveal.reject(error)
    else reveal.resolve()
  }, [])
  return { revealRef, revealRequest, setRevealRequest, settleReveal }
}

function useStableMessageIds(messageIds: ReadonlyArray<string>) {
  // Callers hand over a new array on every render. Restart the restore when the rows change so it can count
  // stable frames even when the panel re-renders.
  const stableIds = useRef(messageIds)
  if (stableIds.current.length !== messageIds.length || stableIds.current.some((id, index) => id !== messageIds[index])) {
    stableIds.current = messageIds
  }
  return stableIds.current
}

export function useConversationScrollMemory({
  listRef,
  chatId,
  viewportKey,
  activationKey,
  enabled,
  messageIds: currentMessageIds,
  isAtBottomRef,
  setFollowingTail,
  loadMessageAnchor,
  discardSaved,
  landOn,
}: UseConversationScrollMemoryOptions): {
  scrollerEl: HTMLElement | null
  scrollerRef: RefObject<HTMLElement | null>
  setScrollerRef: (value: HTMLElement | Window | null) => void
  hasSavedOffBottomPosition: () => boolean
  prepareForSavedPosition: () => boolean
  isPreservingPosition: () => boolean
  forgetSavedPosition: () => void
  openLocation: () => ListLanding | null
  revealMessage: (messageId: string, commit?: UnreadLocatorCommit) => Promise<void>
} {
  const messageIds = useStableMessageIds(currentMessageIds)
  const positionKey = JSON.stringify([viewportKey, chatId])
  const scrollerOwnerRef = useRef<ReadingViewportOwner | null>(null)
  const completedActivationRef = useRef<string | null>(null)
  const restoringActivationRef = useRef<string | null>(null)
  const restoreDeadlineRef = useRef<RestoreDeadline | null>(null)
  const lastActivationRef = useRef<string | null>(null)
  const requestedAnchorRef = useRef<string | null>(null)
  // @@@scroller-out-of-closures — 滚动容器元素**只**以 state 的身份出现在依赖数组与返回值里;闭包一律读
  // scrollerRef.current。React 每一轮渲染的闭包共用一个作用域,而被 useCallback 记住的旧闭包会把整条旧作用域
  // 链留在内存里(换一次会话就多两环);闭包若捕获 scrollerEl,每一环都钉住那一轮的旧容器 —— 连同它底下
  // 整页已卸载的消息行。mac1 2026-09-25:每切一次会话多留 ~905 个脱离文档的节点,97% 经由这里。
  const [scrollerEl, setScrollerEl] = useState<HTMLElement | null>(null)
  const scrollerRef = useRef<HTMLElement | null>(null)
  // @@@restore-ends — 恢复结束(落定、让位给读者、放弃、忘掉)是一次状态变化:isPreservingPosition 换身份,
  // useFollowingTail 按列表电平重算跟尾。从前落定时硬写「不跟尾」,落定在最底(偏移摆不下被夹住)时电平一直是
  // 「在底部」不再翻转,跟尾就再也回不来:画面贴着底,每条新消息却都记进「N 条新消息」。
  const [restoreEnds, restoreEnded] = useReducer((n: number) => n + 1, 0)
  const { revealRef, revealRequest, setRevealRequest, settleReveal } = useMessageRevealState()

  if (lastActivationRef.current !== activationKey) {
    lastActivationRef.current = activationKey
    initializeReadingPosition(positionKey, chatId, landOn, discardSaved)
    completedActivationRef.current = null
    restoreDeadlineRef.current = null
    requestedAnchorRef.current = null
    if (revealRef.current) {
      // A cancellation, not a miss: the reason travels with it so the asker does not read it as 「not found」.
      revealRef.current.reject(new DOMException('The conversation changed before the message was shown', 'AbortError'))
      revealRef.current = null
    }
  }

  // Capture before React replaces this viewport's rows; another surface selecting a chat is irrelevant.
  if (scrollerOwnerRef.current && scrollerOwnerRef.current.key !== positionKey) {
    captureReadingPosition(scrollerOwnerRef.current)
    scrollerOwnerRef.current = null
  }

  const { hasSavedOffBottomPosition, isPreservingPosition, openLocation, prepareForSavedPosition, forgetSavedPosition } =
    useSavedReadingPositionControls({
      activationKey, chatId, enabled, messageIds, isAtBottomRef, setFollowingTail, positionKey,
      completedActivationRef, restoreDeadlineRef, restoringActivationRef, restoreEnds, restoreEnded,
    })

  const setScrollerRef = useCallback((value: HTMLElement | Window | null) => {
    const element = value instanceof HTMLElement ? value : null
    if (element && chatId) showConversation(chatId)
    // A keyed window replacement must keep its requested landing, not capture the departing tail.
    if (!element && scrollerOwnerRef.current && !isPreservingPosition()) captureReadingPosition(scrollerOwnerRef.current)
    scrollerOwnerRef.current = element && chatId
      ? { chatId, key: positionKey, element, captureEnabled: enabled }
      : null
    scrollerRef.current = element
    setScrollerEl(element)
  }, [chatId, positionKey, enabled, isPreservingPosition])

  useCaptureReadingPosition(scrollerEl, scrollerRef, scrollerOwnerRef, isPreservingPosition)

  // Show one message of this conversation, loaded or not: it becomes the position to restore, so a window
  // loaded around it (loadMessageAnchor) remounts the list landing on it, and the settle loop holds it there
  // against whatever else moves the list meanwhile. A one-shot scroll does not survive that remount.
  const revealMessage = useCallback((messageId: string, commit?: UnreadLocatorCommit) => new Promise<void>((resolve, reject) => {
    if (!chatId || !enabled) {
      reject(new Error('The conversation cannot show a message now'))
      return
    }
    revealRef.current?.reject(new Error('Superseded by another message to show'))
    revealRef.current = { chatId, messageId, commit, resolve, reject }
    const height = scrollerRef.current?.clientHeight ?? 0
    positions.set(positionKey, { atBottom: false, messageId, offset: Math.round(height * REVEAL_VIEWPORT_FRACTION) })
    completedActivationRef.current = null
    restoreDeadlineRef.current = null
    requestedAnchorRef.current = null
    isAtBottomRef.current = false
    setFollowingTail(false)
    setRevealRequest((n) => n + 1)
  }), [chatId, enabled, isAtBottomRef, setFollowingTail, positionKey, revealRef, setRevealRequest])

  useRestoreSavedReadingPosition({
    activationKey, chatId, enabled, listRef, isAtBottomRef, messageIds, scrollerEl, scrollerRef, setFollowingTail,
    loadMessageAnchor, forgetSavedPosition, settleReveal, revealRequest, positionKey, completedActivationRef,
    restoreDeadlineRef, requestedAnchorRef, revealRef, lastActivationRef, restoringActivationRef, restoreEnded,
  })

  return { scrollerEl, scrollerRef, setScrollerRef, hasSavedOffBottomPosition, prepareForSavedPosition, isPreservingPosition, forgetSavedPosition, openLocation, revealMessage }
}
