import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { cloudReadTarget, writeRead } from '../readWriter'
import {
  openStreamAtLocator as runOpenStreamAtLocator,
  requestUnreadMessageReveal,
  unreadLocatorOf,
  type OpenableUnreadTarget,
  type UnreadLocator,
  type CapturedUnreadEntry,
} from '../chatUnreadLocator'
import { countUnreadAtOpening, getUnreadLocatorWindow } from '../chatUnreadLocatorMessages'
import { rendererLogger } from '../log'
import { commitUnreadLocatorWindow, type UnreadLocatorCommit } from '../chatUnreadLocatorWindow'

const unreadLog = rendererLogger('chat/unread-opening')

type User = { id: string }
type CancelChatOpenRef = MutableRefObject<(chatId: string, error: Error) => void>

type Deps = {
  user: User | null
  chatsRef: MutableRefObject<ChatItem[]>
  activeChatIdRef: MutableRefObject<string | null>
  isChatOpen: (chatId: string) => boolean
  getMessageSnapshotEpoch: (chatId: string) => number
  setActiveChatId: (chatId: string) => void
  loadChats: (options?: { acceptEmpty?: boolean }) => Promise<void>
  cancelChatOpenRef: CancelChatOpenRef
}

export function useChatUnreadStreamNavigation(deps: Deps) {
  const { getMessageSnapshotEpoch } = deps
  // Callers pass a fresh deps object each render; the navigation callbacks read the latest one so they keep their identity.
  const latestDeps = useRef(deps)
  latestDeps.current = deps
  const chatOpenInFlightRef = useRef(new Set<string>())
  const chatOpenWaitersRef = useRef(new Map<string, Set<{ resolve: () => void; reject: (error: Error) => void }>>())
  const locatorNavigationRef = useRef(new Map<HTMLElement | 'primary', OpenableUnreadTarget & { epoch: number }>())
  const [unreadEntries, setUnreadEntries] = useState<Partial<Record<string, CapturedUnreadEntry & { epoch: number }>>>({})
  const countingRef = useRef(new Map<string, UnreadLocator>())
  useEffect(() => () => { locatorNavigationRef.current.clear(); countingRef.current.clear() }, [deps.user?.id])

  const consumeUnreadEntry = useCallback((chatId: string, locator: UnreadLocator) => {
    if (countingRef.current.get(chatId) === locator) countingRef.current.delete(chatId)
    setUnreadEntries((previous) => {
      if (previous[chatId]?.locator !== locator) return previous
      const { [chatId]: _consumed, ...remaining } = previous
      return remaining
    })
  }, [])

  // A new snapshot epoch replaces the window an entry was captured against. Dropping it is a state change, so memoized
  // readers of entryFor refresh too; the epoch check in entryFor alone is only seen by whoever happens to render next.
  const dropUnreadEntry = useCallback((chatId: string) => {
    countingRef.current.delete(chatId)
    setUnreadEntries((previous) => {
      if (!(chatId in previous)) return previous
      const { [chatId]: _dropped, ...remaining } = previous
      return remaining
    })
  }, [])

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

  const openStreamAtLocator = useCallback(async (chatId: string, saved?: UnreadLocator, viewport?: HTMLElement | null) => {
    const deps = latestDeps.current
    const locator = saved ?? unreadLocatorOf(deps.chatsRef.current.find((chat) => chat.id === chatId))
    if (!locator) {
      deps.setActiveChatId(chatId)
      return
    }
    const target = { chatId, epoch: deps.getMessageSnapshotEpoch(chatId), locator }
    const viewportTarget = viewport ?? 'primary'
    locatorNavigationRef.current.set(viewportTarget, target)
    const isCurrent = () => locatorNavigationRef.current.get(viewportTarget) === target
      && deps.getMessageSnapshotEpoch(chatId) === target.epoch
      && deps.isChatOpen(chatId)
    const assertCurrent = () => {
      if (!isCurrent()) throw new DOMException('Unread navigation was superseded', 'AbortError')
    }
    try {
      await runOpenStreamAtLocator(target, {
        activateChat: async (targetChatId) => {
          if (!viewport) deps.setActiveChatId(targetChatId)
          if (deps.isChatOpen(targetChatId) && !chatOpenInFlightRef.current.has(targetChatId)) return
          await waitForChatOpen(targetChatId)
        },
        ensureMessageLoaded: async (currentTarget) => {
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
          const commit = await loadWindow()
          assertCurrent()
          return commit
        },
        revealMessage: async (currentTarget, commit) => {
          assertCurrent()
          if (commit.revealAt !== null) {
            const at = commit.revealAt
            const target = at ? { ...currentTarget, locator: { ...currentTarget.locator, message_id: at.id, message_seq: at.seq } } : currentTarget
            await requestUnreadMessageReveal(target, isCurrent, viewport, commit)
          }
          // A confirmed entry is consumed before the read RPC: it must not discard a later reading anchor.
          if (saved) consumeUnreadEntry(chatId, saved)
        },
        // An opening that landed on a message addressed to you reads as it is seen: going back up to its first
        // unread must not read past what is still below.
        markRead: async (currentTarget, commit) => { assertCurrent(); if (!saved?.first_call) await writeRead(cloudReadTarget(currentTarget.chatId, null, commit.readSeq)) },
        refreshChats: () => { assertCurrent(); return deps.loadChats({ acceptEmpty: true }) },
      })
    } catch (error) {
      // Switching chat or choosing the latest window cancels this navigation. A
      // failure in the still-current navigation remains visible to the caller.
      if (isCurrent()) throw error
    } finally {
      if (locatorNavigationRef.current.get(viewportTarget) === target) locatorNavigationRef.current.delete(viewportTarget)
    }
  }, [waitForChatOpen, consumeUnreadEntry])

  // @@@6530 微信式打开:有未读的会话也停在最新处,与已读会话同一条路(尾部对账落定时水位提交到尾、角标清零)。
  // 第一条未读只记下来给「↑ 新消息」,点了才走上面的定位;当前会话再点仍直接定位。
  const captureUnreadEntry = useCallback((chatId: string) => {
    const { user, chatsRef } = latestDeps.current
    const chat = chatsRef.current.find((row) => row.id === chatId)
    const locator = unreadLocatorOf(chat)
    if (!locator || !chat || !user) { dropUnreadEntry(chatId); return }
    // Do not replace the first unread by a call. The two actions have separate targets.
    const saved = { ...locator, first_call: null }
    const epoch = getMessageSnapshotEpoch(chatId)
    const entry = { chatId, epoch, locator: saved, count: null, consume: () => consumeUnreadEntry(chatId, saved) }
    const current = () => countingRef.current.get(chatId) === saved
      && latestDeps.current.user?.id === user.id && getMessageSnapshotEpoch(chatId) === epoch
    countingRef.current.set(chatId, saved)
    setUnreadEntries((previous) => ({ ...previous, [chatId]: entry }))
    void countUnreadAtOpening(chatId, user.id, saved.message_seq, chat.next_message_seq, current).then((count) => {
      if (!current()) return
      setUnreadEntries(previous => previous[chatId]?.locator === saved
        ? { ...previous, [chatId]: { ...entry, count } } : previous)
    }).catch((error: unknown) => { if (current()) unreadLog.warn({ chatId, error: String(error) }, 'Could not count opened unread messages') })
  }, [getMessageSnapshotEpoch, consumeUnreadEntry, dropUnreadEntry])
  const openUnreadChat = useCallback(async (chatId: string, alreadyOpen = latestDeps.current.activeChatIdRef.current === chatId): Promise<void> => {
    const deps = latestDeps.current
    const locator = unreadLocatorOf(deps.chatsRef.current.find((chat) => chat.id === chatId))
    if (locator && alreadyOpen) return openStreamAtLocator(chatId)
    captureUnreadEntry(chatId)
    deps.setActiveChatId(chatId)
  }, [captureUnreadEntry, openStreamAtLocator])
  // 窗口被换掉(点了标签跳过去、回到最新页)即作废:epoch 与 ownsChat 同一把尺子。离开这个会话由呈现它的那一面了结
  // (usePresentedUnreadEntry):桌面上群是会话页里的一块,块关了,账号那条线可能还观察着它,epoch 不会变。
  const entryFor = useCallback((chatId: string | null) => {
    const entry = chatId ? unreadEntries[chatId] : null
    return entry && entry.epoch === getMessageSnapshotEpoch(entry.chatId) ? entry : null
  }, [unreadEntries, getMessageSnapshotEpoch])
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
    openStreamAtLocator,
    openUnreadChat, unreadEntry: entry, entryFor, jumpToUnreadEntry, dropUnreadEntry,
    beginChatOpen,
    finishChatOpen,
    cancelChatOpen,
  }
}

/**
 * @@@presented-unread-entry — 「↑ 新消息」属于一次打开,打开在呈现它的那一面上结束:这一面不再显示这条会话
 * (换会话、卸载、整面藏起)时,把它拿着的那条 entry 消掉。再进来时有新未读就重新记一条,没有就没有提示。
 * ❌ 靠「账号那条线还在不在观察这个群」判离开:侧栏打开的群只换会话页的块,不动账号的当前会话,那条线一直观察着上一个群。
 * StrictMode 的卸了再挂与换成新 entry 同一拍里认领回来,不算结束(微任务里再判)。
 */
export function usePresentedUnreadEntry(entry: CapturedUnreadEntry | null | undefined, presenting: boolean): void {
  // Updating the count does not end this same opening.
  const consume = presenting ? entry?.consume ?? null : null
  const claimed = useRef<typeof consume>(null)
  useEffect(() => {
    if (!consume) return
    claimed.current = consume
    return () => {
      claimed.current = null
      queueMicrotask(() => { if (claimed.current !== consume) consume() })
    }
  }, [consume])
}
