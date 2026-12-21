import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type RefObject } from 'react'
import { messageRowElement } from './messageAlbum'
import { rendererLogger } from '../../lib/log'
import { restoreLanding } from '../../lib/listLanding'
import type { FlowListHandle, ListLanding } from '../../lib/flowList'
import { showConversation } from '../../lib/viewStateTable'
import { readWorkspace, writeWorkspace, type WorkspaceNode } from '../../lib/workspace/workspace'
import type { UnreadLocatorCommit } from '../../lib/chatUnreadLocatorWindow'
import { afterPaint } from '../../lib/afterPaint'
import { isDom } from '@shared/dom-realm'

const log = rendererLogger('conversation-scroll')

type ConversationViewportPosition =
  | { atBottom: true }
  | { atBottom: false; messageId: string; offset: number }

// Where each viewport of a conversation was read to, in the chat's workspace node (field `reading:<viewport>`): it
// survives a remount, switching away and a restart. Written on scroll, so an unchanged position is not written again.
type Reading = { position: ConversationViewportPosition }
const readingOf = (positionKey: string): [Exclude<WorkspaceNode, string>, string] => {
  const [viewportKey, chatId] = JSON.parse(positionKey) as [string, string]
  return [['chats', chatId], `reading:${viewportKey}`]
}
const positions = {
  get: (positionKey: string) => readWorkspace<Reading>(...readingOf(positionKey))?.position,
  set: (positionKey: string, position: ConversationViewportPosition) => {
    const [node, field] = readingOf(positionKey)
    if (JSON.stringify(readWorkspace<Reading>(node, field)?.position) !== JSON.stringify(position)) writeWorkspace<Reading>(node, field, { position })
  },
  delete: (positionKey: string) => writeWorkspace(...readingOf(positionKey), undefined),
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
  messageId: string
  commit?: UnreadLocatorCommit
  resolve: () => void
  reject: (error: Error) => void
}

interface ReadingViewportOwner {
  key: string
  element: HTMLElement
  captureEnabled: boolean
}

function captureReadingPosition(owner: ReadingViewportOwner) {
  // Hidden (a retained tab behind another): nothing to read, and hiding is not leaving — what was saved stays.
  if (!owner.captureEnabled) return
  const { scrollHeight, scrollTop, clientHeight } = owner.element
  if (scrollHeight <= 0 || clientHeight <= 0) return
  if (scrollHeight - scrollTop - clientHeight <= AT_BOTTOM_THRESHOLD) {
    positions.set(owner.key, { atBottom: true })
    return
  }

  const viewport = owner.element.getBoundingClientRect()
  let first: SavedMessagePosition | undefined
  let retainedInView = false
  for (const row of owner.element.querySelectorAll<HTMLElement>('[data-msg-id]')) {
    const { top, bottom } = row.getBoundingClientRect()
    if (bottom <= viewport.top || top >= viewport.bottom) continue
    const retained = row.getAttribute('aria-posinset') !== '1'
    retainedInView ||= retained
    const messageId = row.dataset.msgId
    if (!messageId) continue
    const position: SavedMessagePosition = { atBottom: false, messageId, offset: top - viewport.top }
    if (retained) return positions.set(owner.key, position)
    first ??= position
  }
  if (!retainedInView && first) positions.set(owner.key, first)
}

function useCaptureReadingPosition(
  scrollerGeneration: number,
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
  }, [scrollerGeneration, scrollerRef, scrollerOwnerRef])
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
  scrollerGeneration: number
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
  // @@@scroller-out-of-closures — 滚动容器元素只放在 scrollerRef 里,不进 React state,也不进任何闭包或渲染作用域;
  // 换容器只让 scrollerGeneration 加一(依赖数组用它)。React 每一轮渲染的闭包共用一个作用域,被记住的旧闭包会把
  // 整条旧作用域链留在内存里;链上只要有 setState 的 dispatch,它绑着的 hook queue 的 lastRenderedState 就是那一轮
  // 的值。从前容器是 state:聊天面板每卸载一次,旧 queue 就钉住旧容器连同底下整页消息行(Air 12-16 堆快照:13 页)。
  const [scrollerGeneration, scrollerChanged] = useReducer((n: number) => n + 1, 0)
  const scrollerRef = useRef<HTMLElement | null>(null)
  // @@@restore-ends — 恢复结束(落定、让位给读者、放弃、忘掉)是一次状态变化:isPreservingPosition 换身份,
  // useFollowingTail 按列表电平重算跟尾。从前落定时硬写「不跟尾」,落定在最底(偏移摆不下被夹住)时电平一直是
  // 「在底部」不再翻转,跟尾就再也回不来:画面贴着底,每条新消息却都记进「N 条新消息」。
  const [restoreEnds, restoreEnded] = useReducer((n: number) => n + 1, 0)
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

  if (lastActivationRef.current !== activationKey) {
    lastActivationRef.current = activationKey
    if (chatId && landOn) positions.set(positionKey, { atBottom: false, messageId: landOn, offset: LAND_ON_OFFSET })
    else if (chatId && discardSaved) positions.delete(positionKey)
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

  const hasSavedOffBottomPosition = useCallback(() => {
    if (!chatId) return false
    const position = positions.get(positionKey)
    return !!position && !position.atBottom
  }, [chatId, positionKey])

  const isPreservingPosition = useCallback(() => (
    completedActivationRef.current !== activationKey && hasSavedOffBottomPosition()
  // eslint-disable-next-line react-hooks/exhaustive-deps -- restoreEnds is the gate opening (@@@restore-ends)
  ), [activationKey, hasSavedOffBottomPosition, restoreEnds])

  const openLocation = useCallback(() => {
    const position = chatId && enabled && completedActivationRef.current !== activationKey ? positions.get(positionKey) : undefined
    return restoreLanding(position && !position.atBottom ? position : null, messageIds)
  }, [activationKey, chatId, enabled, messageIds, positionKey])

  const prepareForSavedPosition = useCallback(() => {
    if (!hasSavedOffBottomPosition()) return false
    isAtBottomRef.current = false
    setFollowingTail(false)
    return true
  }, [hasSavedOffBottomPosition, isAtBottomRef, setFollowingTail])

  const forgetSavedPosition = useCallback(() => {
    // Only releasing a saved anchor changes the following gate. On an ordinary tail open, signalling a
    // restore here would detach the live scroller ref and synchronously measure the same viewport again.
    const ending = isPreservingPosition()
    if (chatId) positions.delete(positionKey)
    completedActivationRef.current = activationKey
    restoringActivationRef.current = null
    restoreDeadlineRef.current = null
    if (ending) restoreEnded()
  }, [activationKey, chatId, positionKey, isPreservingPosition])

  const setScrollerRef = useCallback((value: HTMLElement | Window | null) => {
    const element = isDom(value, 'HTMLElement') ? value : null
    if (element && chatId) showConversation(chatId)
    // A keyed window replacement must keep its requested landing, not capture the departing tail.
    if (!element && scrollerOwnerRef.current && !isPreservingPosition()) captureReadingPosition(scrollerOwnerRef.current)
    scrollerOwnerRef.current = element && chatId
      ? { key: positionKey, element, captureEnabled: enabled }
      : null
    if (scrollerRef.current === element) return
    scrollerRef.current = element
    scrollerChanged()
  }, [chatId, positionKey, enabled, isPreservingPosition])

  useCaptureReadingPosition(scrollerGeneration, scrollerRef, scrollerOwnerRef, isPreservingPosition)

  // Show one message of this conversation, loaded or not: it becomes the position to restore, so a window
  // loaded around it (loadMessageAnchor) remounts the list landing on it, and the settle loop holds it there
  // against whatever else moves the list meanwhile. A one-shot scroll does not survive that remount.
  const revealMessage = useCallback((messageId: string, commit?: UnreadLocatorCommit) => new Promise<void>((resolve, reject) => {
    if (!chatId || !enabled) {
      reject(new Error('The conversation cannot show a message now'))
      return
    }
    revealRef.current?.reject(new Error('Superseded by another message to show'))
    revealRef.current = { messageId, commit, resolve, reject }
    const height = scrollerRef.current?.clientHeight ?? 0
    positions.set(positionKey, { atBottom: false, messageId, offset: Math.round(height * REVEAL_VIEWPORT_FRACTION) })
    completedActivationRef.current = null
    restoreDeadlineRef.current = null
    requestedAnchorRef.current = null
    isAtBottomRef.current = false
    setFollowingTail(false)
    setRevealRequest((n) => n + 1)
  }), [chatId, enabled, isAtBottomRef, setFollowingTail, positionKey])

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
    const waitForRestoreAnchor = () => {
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

    const reconcileRestoredAnchor = (index: number, scroller: HTMLElement) => {
      restoringActivationRef.current = activationKey
      isAtBottomRef.current = false
      setFollowingTail(false)

      let frame = 0
      let stableFrames = 0
      const mountedRow = () => messageRowElement(scroller, position.messageId)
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
      if (!mountedRow()) listRef.current?.scrollToIndex({ index, align: 'start', offset: -position.offset })
      // An already loaded target also moves before paint; a window replacement uses openLocation above.
      settle(performance.now())
      return () => {
        cancelAnimationFrame(frame)
        for (const type of inputs) scroller.removeEventListener(type, yieldToReader)
        if (restoringActivationRef.current === activationKey) restoringActivationRef.current = null
      }
    }

    const index = messageIds.indexOf(position.messageId)
    return index < 0 ? waitForRestoreAnchor() : reconcileRestoredAnchor(index, scroller)
  }, [
    activationKey, chatId, enabled, listRef, isAtBottomRef, messageIds, scrollerGeneration, setFollowingTail, loadMessageAnchor,
    forgetSavedPosition, settleReveal, revealRequest, positionKey,
  ])

  return { scrollerGeneration, scrollerRef, setScrollerRef, hasSavedOffBottomPosition, prepareForSavedPosition, isPreservingPosition, forgetSavedPosition, openLocation, revealMessage }
}
