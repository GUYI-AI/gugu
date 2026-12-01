import { useCallback, useEffect, useRef, useState, type MutableRefObject, type SetStateAction } from 'react'
import type { ChatItem, ChatUnreadLocator, MessageItem } from '@gugu/core/shared/types/chat'
import { mergeMessagesById } from '@gugu/core/shared/ui/messageListModels'
import { cloudReadTarget, writeRead } from '../readWriter'
import {
  openStreamAtLocator as runOpenStreamAtLocator,
  requestUnreadMessageReveal,
  type OpenableUnreadTarget,
  type CapturedUnreadEntry,
} from '../chatUnreadLocator'
import { getUnreadLocatorWindow } from '../chatUnreadLocatorMessages'
import {
  commitUnreadLocatorWindow,
  selectRetainedStreamRows,
  type UnreadLocatorCommit,
} from '../chatUnreadLocatorWindow'

type User = { id: string }
type CancelChatOpenRef = MutableRefObject<(chatId: string, error: Error) => void>

type Deps = {
  user: User | null
  chatsRef: MutableRefObject<ChatItem[]>
  activeChatIdRef: MutableRefObject<string | null>
  isChatOpen: (chatId: string) => boolean
  threadRootOf: (chatId: string) => string | null
  getMessageSnapshotEpoch: (chatId: string) => number
  setActiveChatId: (chatId: string) => void
  setActiveThreadRootId: (rootId: string | null, chatId: string) => void
  setLoadingThread: (loading: boolean, chatId: string) => void
  setThreadMessages: (value: SetStateAction<MessageItem[]>, chatId: string) => void
  loadChats: (options?: { acceptEmpty?: boolean }) => Promise<void>
  cancelChatOpenRef: CancelChatOpenRef
}

type ViewportTarget = OpenableUnreadTarget & { epoch: number }
type ViewportKey = HTMLElement | 'primary'
type ViewportNavigations = MutableRefObject<Map<ViewportKey, ViewportTarget>>
type ConsumeUnread = (chatId: string, locator: ChatUnreadLocator) => void

function useUnreadEntries(chatsRef: Deps['chatsRef'], getMessageSnapshotEpoch: Deps['getMessageSnapshotEpoch']) {
  const [unreadEntries, setUnreadEntries] = useState<Record<string, CapturedUnreadEntry & { epoch: number }>>({})

  const consumeUnreadEntry = useCallback((chatId: string, locator: ChatUnreadLocator) => {
    setUnreadEntries((previous) => {
      if (previous[chatId]?.locator !== locator) return previous
      const { [chatId]: _consumed, ...remaining } = previous
      return remaining
    })
  }, [])

  // A new snapshot epoch replaces the window an entry was captured against. Dropping it is a state change, so memoized
  // readers of entryFor refresh too; the epoch check in entryFor alone is only seen by whoever happens to render next.
  const dropUnreadEntry = useCallback((chatId: string) => {
    setUnreadEntries((previous) => {
      if (!(chatId in previous)) return previous
      const { [chatId]: _dropped, ...remaining } = previous
      return remaining
    })
  }, [])

  // @@@6530 微信式打开:有未读的会话也停在最新处,与已读会话同一条路(尾部对账落定时水位提交到尾、角标清零)。
  // 第一条未读只记下来给「↑ N 条新消息」,点了才走上面的定位;话题流未读、当前会话再点仍直接定位。
  const captureUnreadEntry = useCallback((chatId: string) => {
    const locator = chatsRef.current.find((chat) => chat.id === chatId)?.unread_locator
    if (locator?.message_id && locator.message_seq != null) {
      const saved = { ...locator, message_id: locator.message_id, message_seq: locator.message_seq }
      const entry = { chatId, epoch: getMessageSnapshotEpoch(chatId), locator: saved, consume: () => consumeUnreadEntry(chatId, saved) }
      setUnreadEntries((previous) => ({ ...previous, [chatId]: entry }))
    } else dropUnreadEntry(chatId) // an opening with nothing new has no first unread: an earlier opening's pill goes
  }, [chatsRef, getMessageSnapshotEpoch, consumeUnreadEntry, dropUnreadEntry])

  // 窗口被换掉(点了标签跳过去、回到最新页)即作废:epoch 与 ownsChat 同一把尺子。离开这个会话由呈现它的那一面了结
  // (usePresentedUnreadEntry):桌面上群是会话页里的一块,块关了,账号那条线可能还观察着它,epoch 不会变。
  const entryFor = useCallback((chatId: string | null) => {
    const entry = chatId ? unreadEntries[chatId] : null
    return entry && entry.epoch === getMessageSnapshotEpoch(entry.chatId) ? entry : null
  }, [unreadEntries, getMessageSnapshotEpoch])
  return { consumeUnreadEntry, dropUnreadEntry, captureUnreadEntry, entryFor }
}

async function loadUnreadWindow(
  deps: Deps,
  currentTarget: OpenableUnreadTarget,
  assertCurrent: () => void,
  isCurrent: () => boolean,
  markThreadActivated: () => void,
): Promise<UnreadLocatorCommit> {
  assertCurrent()
  const userId = deps.user?.id
  if (!userId) throw new Error('Cannot open unread locator without an account')
  // @@@4258 — 锚点两侧各取一页：锚点页给上文与锚点本身，forward 页把窗口延伸到 stream 尾部。
  // 只取锚点页会让行集停在第一条未读，而水位随后越过它 → badge 少一、消息不可见（消息区没有
  // 「加载更新」入口，只能切走再切回才刷回来）。够没够到尾部由 forward 页的填充结果判定。
  const loadWindow = async (): Promise<UnreadLocatorCommit> => {
    const pages = await getUnreadLocatorWindow(currentTarget.chatId, currentTarget.locator, userId)
    return commitUnreadLocatorWindow({ anchorSeq: currentTarget.locator.message_seq, ...pages })
  }
  // 保留既有行时按 locator 的 stream 归属过滤：thread 视图是一个扁平数组，而这条路**不经过
  // openThread**（那里才有 setThreadMessages([]) 的清空），跨 root 保留会把上一个话题的回复混进来。
  const retain = (previous: readonly MessageItem[], commit: UnreadLocatorCommit) =>
    selectRetainedStreamRows(previous, commit, currentTarget.locator)
  if (currentTarget.locator.stream_kind === 'thread') {
    const rootId = currentTarget.locator.thread_root_id
    if (!rootId) throw new Error(`Thread locator ${currentTarget.locator.stream_id} has no root`)
    markThreadActivated()
    deps.setActiveThreadRootId(rootId, currentTarget.chatId)
    deps.setLoadingThread(true, currentTarget.chatId)
    try {
      const commit = await loadWindow()
      assertCurrent()
      deps.setThreadMessages((previous) => mergeMessagesById(retain(previous, commit), commit.rows, currentTarget.chatId), currentTarget.chatId)
      return commit
    } finally {
      if (isCurrent()) deps.setLoadingThread(false, currentTarget.chatId)
    }
  }
  const commit = await loadWindow()
  assertCurrent()
  return commit
}

function isUnreadViewportCurrent(
  deps: Deps,
  viewportTarget: ViewportKey,
  locatorNavigationRef: ViewportNavigations,
  target: ViewportTarget,
  threadActivated: boolean,
): boolean {
  return locatorNavigationRef.current.get(viewportTarget) === target
    && deps.getMessageSnapshotEpoch(target.chatId) === target.epoch
    && deps.isChatOpen(target.chatId)
    && (!threadActivated || deps.threadRootOf(target.chatId) === target.locator.thread_root_id)
}

async function navigateUnreadViewport(
  deps: Deps,
  chatId: string,
  saved: ChatUnreadLocator | undefined,
  viewport: HTMLElement | null | undefined,
  locatorNavigationRef: ViewportNavigations,
  chatOpenInFlightRef: MutableRefObject<Set<string>>,
  waitForChatOpen: (chatId: string) => Promise<void>,
  consumeUnreadEntry: ConsumeUnread,
): Promise<void> {
  const locator = saved ?? deps.chatsRef.current.find((chat) => chat.id === chatId)?.unread_locator
  if (!locator) {
    deps.setActiveChatId(chatId)
    return
  }
  if (!locator.message_id || locator.message_seq == null) {
    throw new Error(`Unread stream ${locator.stream_id} has no openable message locator`)
  }
  const target = { chatId, epoch: deps.getMessageSnapshotEpoch(chatId), locator: { ...locator, message_id: locator.message_id, message_seq: locator.message_seq } }
  const viewportTarget = viewport ?? 'primary'
  locatorNavigationRef.current.set(viewportTarget, target)
  let threadActivated = false
  const isCurrent = () => isUnreadViewportCurrent(deps, viewportTarget, locatorNavigationRef, target, threadActivated)
  const assertCurrent = () => {
    if (!isCurrent()) throw new DOMException('Unread navigation was superseded', 'AbortError')
  }
  try {
    await runOpenStreamAtLocator(target, {
      activateChat: async (targetChatId) => {
        if (!viewport) deps.setActiveChatId(targetChatId)
        if (deps.isChatOpen(targetChatId) && !chatOpenInFlightRef.current.has(targetChatId)) return
        const ready = waitForChatOpen(targetChatId)
        await ready
      },
      ensureMessageLoaded: (currentTarget) =>
        loadUnreadWindow(deps, currentTarget, assertCurrent, isCurrent, () => { threadActivated = true }),
      revealMessage: async (currentTarget, commit) => {
        assertCurrent()
        await requestUnreadMessageReveal(currentTarget, isCurrent, viewport, commit)
        // A confirmed entry is consumed before the read RPC: it must not discard a later reading anchor.
        if (saved) consumeUnreadEntry(chatId, saved)
      },
      // An opening that landed on a message addressed to you reads as it is seen: going back up to its first
      // unread must not read past what is still below.
      markRead: async (currentTarget, commit) => { assertCurrent(); if (!saved?.first_addressed_message_id) await writeRead(cloudReadTarget(currentTarget.chatId, currentTarget.locator.thread_root_id, commit.readSeq)) },
      refreshChats: () => { assertCurrent(); return deps.loadChats({ acceptEmpty: true }) },
    })
  } catch (error) {
    // Switching chat or choosing the latest window cancels this navigation. A
    // failure in the still-current navigation remains visible to the caller.
    if (isCurrent()) throw error
  } finally {
    if (locatorNavigationRef.current.get(viewportTarget) === target) locatorNavigationRef.current.delete(viewportTarget)
  }
}

export function useChatUnreadStreamNavigation(deps: Deps) {
  const { getMessageSnapshotEpoch } = deps
  // Callers pass a fresh deps object each render; the navigation callbacks read the latest one so they keep their identity.
  const latestDeps = useRef(deps)
  latestDeps.current = deps
  const chatOpenInFlightRef = useRef(new Set<string>())
  const chatOpenWaitersRef = useRef(new Map<string, Set<{ resolve: () => void; reject: (error: Error) => void }>>())
  const locatorNavigationRef = useRef(new Map<ViewportKey, ViewportTarget>())
  const { consumeUnreadEntry, dropUnreadEntry, captureUnreadEntry, entryFor } = useUnreadEntries(deps.chatsRef, getMessageSnapshotEpoch)
  useEffect(() => () => { locatorNavigationRef.current.clear() }, [deps.user?.id])

  const settleChatOpen = useCallback((chatId: string, error?: Error) => {
    const waiters = chatOpenWaitersRef.current.get(chatId)
    if (!waiters) return
    chatOpenWaitersRef.current.delete(chatId)
    for (const waiter of waiters) error ? waiter.reject(error) : waiter.resolve()
  }, [])

  const waitForChatOpen = useCallback((chatId: string): Promise<void> => new Promise((resolve, reject) => {
    const waiters = chatOpenWaitersRef.current.get(chatId) ?? new Set()
    waiters.add({ resolve, reject })
    chatOpenWaitersRef.current.set(chatId, waiters)
  }), [chatOpenWaitersRef])

  const ownsChat = useCallback((chatId: string) => {
    return [...locatorNavigationRef.current.values()].some((target) => target.chatId === chatId && target.epoch === getMessageSnapshotEpoch(chatId))
  }, [getMessageSnapshotEpoch])
  const ownsThread = useCallback((chatId: string, rootId: string) =>
    [...locatorNavigationRef.current.values()].some((target) => target.chatId === chatId && target.epoch === getMessageSnapshotEpoch(chatId)
      && target.locator.stream_kind === 'thread' && target.locator.thread_root_id === rootId), [getMessageSnapshotEpoch])

  const openStreamAtLocator = useCallback(
    (chatId: string, saved?: ChatUnreadLocator, viewport?: HTMLElement | null): Promise<void> =>
      navigateUnreadViewport(latestDeps.current, chatId, saved, viewport, locatorNavigationRef, chatOpenInFlightRef, waitForChatOpen, consumeUnreadEntry),
    [waitForChatOpen, consumeUnreadEntry],
  )

  const openUnreadChat = useCallback(async (chatId: string, alreadyOpen = latestDeps.current.activeChatIdRef.current === chatId): Promise<void> => {
    const deps = latestDeps.current
    const locator = deps.chatsRef.current.find((chat) => chat.id === chatId)?.unread_locator
    if (locator && (locator.stream_kind === 'thread' || alreadyOpen)) return openStreamAtLocator(chatId)
    captureUnreadEntry(chatId)
    deps.setActiveChatId(chatId)
  }, [captureUnreadEntry, openStreamAtLocator])
  const entry = entryFor(deps.activeChatIdRef.current)
  const jumpRef = useRef<(chatId?: string | null, viewport?: HTMLElement | null) => Promise<void>>(() => Promise.resolve())
  jumpRef.current = (chatId = deps.activeChatIdRef.current, viewport) => {
    const target = entryFor(chatId)
    return target ? openStreamAtLocator(target.chatId, target.locator, viewport) : Promise.resolve()
  }
  const jumpToUnreadEntry = useCallback((chatId?: string | null, viewport?: HTMLElement | null) => jumpRef.current(chatId, viewport), [])

  const beginChatOpen = useCallback((chatId: string) => {
    chatOpenInFlightRef.current.add(chatId)
    captureUnreadEntry(chatId)
  }, [captureUnreadEntry])
  const finishChatOpen = useCallback((chatId: string, error?: Error) => {
    chatOpenInFlightRef.current.delete(chatId)
    settleChatOpen(chatId, error)
  }, [settleChatOpen])
  const cancelChatOpen = useCallback((chatId: string, error: Error) => {
    chatOpenInFlightRef.current.delete(chatId)
    settleChatOpen(chatId, error)
  }, [settleChatOpen])
  deps.cancelChatOpenRef.current = cancelChatOpen

  return {
    ownsChat,
    ownsThread,
    openStreamAtLocator,
    openUnreadChat, unreadEntry: entry, entryFor, jumpToUnreadEntry, dropUnreadEntry,
    beginChatOpen,
    finishChatOpen,
    cancelChatOpen,
  }
}

/**
 * @@@presented-unread-entry — 「↑ N 条新消息」属于一次打开,打开在呈现它的那一面上结束:这一面不再显示这条会话
 * (换会话、卸载、整面藏起)时,把它拿着的那条 entry 消掉。再进来时有新未读就重新记一条,没有就没有提示。
 * ❌ 靠「账号那条线还在不在观察这个群」判离开:侧栏打开的群只换会话页的块,不动账号的当前会话,那条线一直观察着上一个群。
 * StrictMode 的卸了再挂与换成新 entry 同一拍里认领回来,不算结束(微任务里再判)。
 */
export function usePresentedUnreadEntry(entry: CapturedUnreadEntry | null | undefined, presenting: boolean): void {
  const shown = presenting ? entry ?? null : null
  const claimed = useRef<CapturedUnreadEntry | null>(null)
  useEffect(() => {
    if (!shown) return
    claimed.current = shown
    return () => {
      claimed.current = null
      queueMicrotask(() => { if (claimed.current !== shown) shown.consume() })
    }
  }, [shown])
}
