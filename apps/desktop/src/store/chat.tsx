import { createAccountList, type AccountList, type ListLoad } from '../lib/sync/accountList'
import { createAccountListeners } from '../lib/account/accountLog'
import { requests } from '../lib/connection/clock'
import { forgetMessageAgentWakes } from '../lib/messageAgentWakes'
import { useLocalConversationHiding } from './useLocalConversationHiding'
import type { UnreadLocatorCommit } from '../lib/chatUnreadLocatorWindow'
import { topicService } from '../lib/topics'
import { readableTopic } from '../lib/readableTopic'
import { noteGroupArchived } from '../lib/archivedGroupsRead'
import type { ConversationViewport } from './chatWindowCache'
import { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo, type SetStateAction } from 'react'
import { announceMessageGone } from '../lib/messageGone'
import { chatService } from '../lib/chat'
import { isLifecycleCancellation } from '../lib/authBoundedFetch'
import { useAuth } from './auth'
import { useToast, type ToastType } from '../components/toastContext'
import { chatAttention } from '@gugu/core/shared/ui/chatModels'
import { writeRead } from '../lib/readWriter'
import { useGroupCreation } from './useGroupCreation'
import { optimisticReplyFields, upsertMessageById } from '@gugu/core/shared/ui/messageListModels'
import { useDevicePreferences } from '../lib/devicePreferences'
import { requestAlertPermissionOnce } from '../lib/systemPermissions'
import { imSelectors, openImRepository, provideImRepositoryOpener, type AccountImRepository } from '../lib/imRepository'
import { closeImRepository, completeWindowIdentities, subscribeIdentities } from '../lib/chatMessageWindowPublication'
import { bindMessageWindows, seedCacheFromDisk } from './chatDiskWindow'
import { platform } from '../platform'
import { bindOutboxActions, createOutboxWiring, type OutboxWiring } from './chatOutboxWiring'
import { markLatestThreadRead } from '../lib/chatUnreadLocator'
import { useChatUnreadStreamNavigation } from '../lib/chatUnreadStreamNavigation'
import { ChatStoreProvider, type ChatContextValue, type SendMessageOptions, type SendAttachmentOptions, useDraftAttachmentsStore, useDraftMentionsStore, useTextDraftStore, useDraftQuotesStore, useDraftWhispersStore } from './chatContext'
import { withPendingRows } from './threadScope'
import { attachChatLine } from '../lib/chatLineChannel'
import { isChatShown, isAppActive, onChatsSeen } from '../lib/onScreenChat'
import { useMessageReadFailures, useMessageSnapshotEpochs } from './chatMessageReads'
import { useChatLine, type ChatConversationAccess } from './useChatConversation'
import { useActiveChatTransitionState } from './activeChatTransition'
import { fetchChatHistoryPage, restoreChatHistoryAnchor, fetchThreadMessages, openConversationWindow, refreshConversationWindow, useChatWindowCache, type WindowObserver } from './chatWindowPublication'
import { maxMainlineSeq } from './chatMessageWindow'
import type { ChatItem, MessageItem, NotificationLevel } from '@gugu/core/shared/types/chat'
import { subscribeAgentPresenceChanges, subscribeAgentPresenceRosters } from '../lib/agentPresenceStore'
import { sendAttachmentBatch } from '../components/chat/sendAttachmentBatch'
import { i18n } from '../i18n'
import { rendererLogger } from '../lib/log'
import { enqueueReaction, registerReactions, wishReaction } from '../lib/outbox/kinds/reaction'
const storeLog = rendererLogger('chat/store')
const NOT_READ: ListLoad = { read: false, state: 'idle' }
export function ChatProvider({ children, active = true }: { children: React.ReactNode; active?: boolean }) {
  const { user: authenticatedUser } = useAuth(), user = active ? authenticatedUser : null
  const { toast } = useToast()
  const userId = user?.id ?? null
  const devicePreferences = useDevicePreferences()
  const alertsRef = useRef(devicePreferences)
  alertsRef.current = devicePreferences
  /** My list as it is drawn (@@@list-view); the ref is ahead of the render by at most one. */
  const [chats, setChats] = useState<ChatItem[]>([])
  const chatsRef = useRef<ChatItem[]>(chats)
  const publishChats = useCallback((rows: ChatItem[]) => { chatsRef.current = rows; setChats(rows) }, [])
  const [identitiesById, setIdentitiesById] = useState<ReturnType<typeof imSelectors.identitiesById>>({})
  const [profilesById, setProfilesById] = useState<ReturnType<typeof imSelectors.profilesById>>({})
  const [activeChatId, setActiveChatIdState] = useActiveChatTransitionState()
  const [chatsLoad, setChatsLoad] = useState<ListLoad>(NOT_READ) // failed = 最近一次读失败了(#2118:空着不是「没有」)
  const { track: trackMessageRead, noteFreshRead: noteFreshMessageRead, failureOf: messageReadFailureOf } = useMessageReadFailures() // #7199 读失败按会话、按最新一次读记
  const { dropTextDraft, ...textDraftContext } = useTextDraftStore(userId)
  const draftMentionContext = useDraftMentionsStore(userId), draftQuoteContext = useDraftQuotesStore(), draftWhisperContext = useDraftWhispersStore()
  // @@@draft-attachment (#1872) - per-chat queued-attachment store (state/set/get/drop live in the hook).
  const { dropDraftAttachments, ...draftAttachmentContext } = useDraftAttachmentsStore()
  const onRemovedRef = useRef<(chatId: string) => void>(() => undefined)
  const cancelChatOpenRef = useRef<(chatId: string, error: Error) => void>(() => undefined)
  const unreadNavigationRef = useRef<ReturnType<typeof useChatUnreadStreamNavigation> | null>(null)
  const activeThreadRootIdRef = useRef<string | null>(null)
  // Account facts/read ownership are shared; history and navigation belong to each presenter.
  const { cache } = useChatWindowCache(userId, chatsRef)
  const startConversationRef = useRef<(chatId: string) => () => void>(() => () => undefined)
  const subscribeChatWindow = useCallback<ChatConversationAccess['subscribe']>((chatId, listener, viewport) =>
    cache.subscribe(chatId, listener, () => startConversationRef.current(chatId), viewport), [cache])
  // revalidateInFlightRef: chatIds whose background fetch is currently in flight.
  // Used by smoke pollUntilCacheHitRevalidated to wait for SWR completion.
  const revalidateInFlightRef = useRef<Set<string>>(new Set())
  const imRepositoryRef = useRef<AccountImRepository | null>(null)
  const imRepositoryPromiseRef = useRef<{ accountId: string; promise: Promise<AccountImRepository> } | null>(null)
  const accountRef = useRef<AccountList | null>(null)
  // Who reads the account log's events: they outlive the account they are told about.
  const accountListeners = useMemo(() => createAccountListeners(requests), [])
  const imRepositoryScope = useMemo(() => ({ accountId: userId, disposed: false }), [userId])
  const outboxRef = useRef<OutboxWiring | null>(null)
  // Live mirrors for the debug bridge; async window reads are fenced by their observer and snapshot epoch.
  const activeChatIdRef = useRef<string | null>(null)
  const messagesRef = useRef<MessageItem[]>([])
  const hasMoreOlderRef = useRef(false)
  const loadingMessagesRef = useRef<boolean>(false)

  // Sync refs synchronously with state so debug bridge reads consistent values.
  useLayoutEffect(() => { activeChatIdRef.current = activeChatId }, [activeChatId])

  // Install global debug bridge once. Closure captures refs (live values).
  useEffect(() => {
    window.__chatDebug = {
      getActiveChatId: () => activeChatIdRef.current,
      getMessagesCount: () => messagesRef.current.length,
      getLoadingMessages: () => loadingMessagesRef.current,
      getCachedChatIds: () => Array.from(cache.keys()),
      getMessagesCallCount: () =>
        Object.values(chatService._callCountsBySource).reduce((a, b) => a + b, 0),
      getCallCountsBySource: () => ({ ...chatService._callCountsBySource }),
      getRevalidateInFlight: () => Array.from(revalidateInFlightRef.current),
    }
  }, [cache, messagesRef])

  const setMessagesAndCache = useCallback((updater: SetStateAction<MessageItem[]>, chatId: string | null) => {
    if (!chatId) return
    cache.update(chatId, updater)
  }, [cache])
  const memberReadPorts = useCallback((chatId: string) => ({
    setMemberReadSeqs: (update: (prev: Record<string, number>) => Record<string, number>, joins?: (prev: Record<string, number>) => Record<string, number>) => {
      const view = cache.view(chatId)
      cache.patchView(chatId, { memberReadSeqs: update(view.memberReadSeqs), ...(joins ? { memberJoinSeqs: joins(view.memberJoinSeqs) } : {}) })
    },
    readMemberReadSeqs: () => cache.view(chatId).memberReadSeqs,
  }), [cache])
  const setThreadMessagesFor = useCallback((chatId: string, updater: SetStateAction<MessageItem[]>) => {
    const previous = cache.view(chatId).threadMessages
    cache.patchView(chatId, { threadMessages: typeof updater === 'function' ? updater(previous) : updater })
  }, [cache])
  const getImRepository = useCallback(async (): Promise<AccountImRepository> => {
    if (!userId) throw new Error('Cannot open IM repository without an account')
    if (imRepositoryScope.disposed) throw new Error(`IM repository scope ${userId} disposed`)
    if (imRepositoryRef.current?.accountId === userId) return imRepositoryRef.current
    if (imRepositoryPromiseRef.current?.accountId === userId) return imRepositoryPromiseRef.current.promise
    const promise: Promise<AccountImRepository> = openImRepository(userId).catch((error: unknown) => {
      if (imRepositoryPromiseRef.current?.promise === promise) imRepositoryPromiseRef.current = null
      throw error
    })
    imRepositoryPromiseRef.current = { accountId: userId, promise }
    const repository = await promise
    if (imRepositoryScope.disposed || imRepositoryPromiseRef.current?.promise !== promise) {
      repository.close()
      throw new Error(`IM repository scope ${userId} was disposed or superseded during open`)
    }
    imRepositoryRef.current = repository
    bindMessageWindows(userId, cache)
    subscribeIdentities(repository, setIdentitiesById, setProfilesById) // the names before the rows that draw them
    accountRef.current = createAccountList({
      repository, listeners: accountListeners, publish: publishChats, load: setChatsLoad, alerts: () => alertsRef.current,
      removed: chatId => onRemovedRef.current(chatId),
      unreadable: (chatId) => { bumpEpochRef.current(chatId); cache.delete(chatId) },
      atEnd: chatId => cache.isObserved(chatId) && cache.isFollowingTail(chatId) && !unreadNavigationRef.current?.ownsChat(chatId),
      newest: chatId => maxMainlineSeq(cache.rows(chatId)),
    })
    return repository
  }, [accountListeners, cache, imRepositoryScope, publishChats, userId])
  /** The account's list, once its local store is open. */
  const openAccount = useCallback(async (): Promise<AccountList> => { await getImRepository(); return accountRef.current! }, [getImRepository])

  useEffect(() => {
    imRepositoryScope.disposed = false // StrictMode replays setup; a real unmount has no re-arm.
    publishChats([])
    setChatsLoad(NOT_READ) // 换号 / 登出:上一个号的读失败 ❌ 带到下一个号的「群」那一格
    const open = (): void => void getImRepository().then(() => requests.done('account open'), (error: unknown) => {
      if (imRepositoryScope.disposed) return
      storeLog.error({ error }, 'open IM repository failed')
      setChatsLoad({ read: false, state: 'failed' }) // an empty list here is a failure, not "no conversations"
      requests.failed('account open', open)
    })
    if (userId) open()
    // Read models outside the chat provider open this account's repository through the same opener (@@@one-opener).
    const stopOffering = userId ? provideImRepositoryOpener(userId, { open: getImRepository, now: () => imRepositoryRef.current }) : undefined
    return () => {
      imRepositoryScope.disposed = true
      stopOffering?.()
      requests.done('account open')
      accountRef.current?.stop()
      accountRef.current = null
      forgetMessageAgentWakes()
      outboxRef.current?.dispose()
      const pending = imRepositoryPromiseRef.current
      imRepositoryPromiseRef.current = null
      void pending?.promise.then(closeImRepository, () => {})
      imRepositoryRef.current = null
    }
  }, [getImRepository, imRepositoryScope, publishChats, userId])
  const { subscribe: subscribeAccountRevision } = accountListeners

  // Rows live in the message store (messageIngest); a window that reaches the screen only completes its senders' identities.
  const completeIdentities = useCallback((chatId: string): void => {
    void getImRepository().then((repository) => completeWindowIdentities(repository, chatId, cache.shownRows(chatId), cache.peopleRead(chatId)))
      .catch((err: unknown) => console.error('[ChatStore] complete window identities failed', err))
  }, [cache, getImRepository])

  // @@@send-outbox (#1762 洞③/#1941) — 账号级接线在 effect 中创建;io 经 outboxDepsRef 惰性委托。
  // depsRef 在每次 render 末尾刷新;context 操作经同一 wiring ref 调用。
  const userRef = useRef(user)
  userRef.current = user
  const outboxDepsRef = useRef<{
    setMessagesAndCache: (updater: (prev: MessageItem[]) => MessageItem[], chatId: string) => void
    setThreadMessages: (updater: SetStateAction<MessageItem[]>, chatId: string) => void
    toast: (message: string, type?: ToastType) => void
    appendMessage: (message: MessageItem) => void
  } | null>(null)
  // 启动恢复(reload/崩溃后未送达的行重建 + 续投)+ 后端恢复 kick;换用户重跑(db 句柄按 user 隔离)。
  useEffect(() => {
    if (!userId) return
    const wiring = createOutboxWiring({
      getImRepository,
      user: () => userRef.current ? { id: userRef.current.id, nickname: userRef.current.nickname, avatarUrl: userRef.current.avatarUrl ?? null } : null,
      chats: () => chatsRef.current,
      identity: (id) => imRepositoryRef.current?.snapshot().identity.find((row) => row.id === id)?.value,
      chatShown: isChatShown,
      activeThreadRootId: (chatId) => chatId ? cache.view(chatId).activeThreadRootId : activeThreadRootIdRef.current,
      setMessagesAndCache: (updater, chatId) => outboxDepsRef.current?.setMessagesAndCache(updater, chatId),
      setThreadMessages: (updater, chatId) => outboxDepsRef.current?.setThreadMessages(updater, chatId),
      sent: (message) => accountRef.current?.sent(message),
      toast: (message, type) => outboxDepsRef.current?.toast(message, type),
      appendMessage: (message) => outboxDepsRef.current?.appendMessage(message),
    })
    outboxRef.current = wiring
    const stopWatching = wiring.restoreAndWatch()
    return () => {
      stopWatching()
      wiring.dispose()
      if (outboxRef.current === wiring) outboxRef.current = null
    }
  }, [cache, userId, getImRepository, chatsRef])

  const { epochOf: getMessageSnapshotEpoch, bump: bumpMessageSnapshotEpoch } = useMessageSnapshotEpochs((id) => unreadNavigationRef.current?.dropUnreadEntry(id))

  const bumpEpochRef = useRef(bumpMessageSnapshotEpoch)
  bumpEpochRef.current = bumpMessageSnapshotEpoch

  const invalidateMessageSnapshots = useCallback((chatId: string): number => {
    const next = bumpMessageSnapshotEpoch(chatId)
    cache.getHistory(chatId)?.invalidate()
    return next
  }, [bumpMessageSnapshotEpoch, cache])

  // What may make a conversation read (@@@in-view): its window follows its end again, it is put on screen, the app is back.
  const inView = useCallback((chatId: string) => accountRef.current?.inView(chatId), [])
  useEffect(() => onChatsSeen(ids => ids.forEach(inView)), [inView])
  const setFollowingTail = useCallback<ChatConversationAccess['setFollowingTail']>((chatId, viewport, following) => {
    cache.setFollowingTail(chatId, viewport, following)
    if (following) inView(chatId)
  }, [cache, inView])

  const refreshChats = useCallback(async () => (await openAccount()).refresh(), [openAccount])
  const readChatRows = useCallback(async (chatIds: readonly string[]) => (await openAccount()).rows(chatIds), [openAccount])
  const upsertChat = useCallback((chat: ChatItem) => { accountRef.current?.opened(chat) }, [])

  const applyFreshMessageSnapshot = useCallback((chatId: string, msgs: MessageItem[], epoch: number): MessageItem[] | null => {
    if (epoch !== getMessageSnapshotEpoch(chatId)) return null
    cache.set(chatId, msgs)
    completeIdentities(chatId)
    return cache.get(chatId) ?? []
  }, [cache, completeIdentities, getMessageSnapshotEpoch])

  const refreshMessages = useCallback(async (chatId = activeChatIdRef.current ?? undefined) => {
    if (!chatId || !userId) return
    const epoch = getMessageSnapshotEpoch(chatId)
    return refreshConversationWindow({ chatId, userId, revalidating: revalidateInFlightRef.current, track: trackMessageRead,
      commit: (rows) => { applyFreshMessageSnapshot(chatId, rows, epoch) } })
  }, [applyFreshMessageSnapshot, getMessageSnapshotEpoch, trackMessageRead, userId])

  const commitHistoryWindow = useCallback((chatId: string, messages: MessageItem[], atTail: boolean) => {
    if (atTail) cache.establishTail(chatId, messages)
    else cache.update(chatId, messages)
    completeIdentities(chatId)
  }, [cache, completeIdentities])
  const loadHistoryPage = useCallback(async (direction: 'older' | 'newer' | 'latest', chatId = activeChatIdRef.current, viewport?: ConversationViewport) => {
    if (!userId || !chatId) return
    const targetWindow = cache.history(chatId, viewport)
    try {
      const changed = await targetWindow.load(direction, fetchChatHistoryPage(userId))
      const { chatId: loadedChatId, messages } = targetWindow.getSnapshot()
      if (!loadedChatId) return
      if (changed) commitHistoryWindow(loadedChatId, messages, direction === 'latest')
      if (direction !== 'older') noteFreshMessageRead(loadedChatId) // #7199 往新翻 / 回到最新成了:读得到最新的了
    } catch (err) {
      if (!isLifecycleCancellation(err)) console.error('[ChatStore] history page failed', err)
      throw err
    }
  }, [userId, cache, commitHistoryWindow, noteFreshMessageRead])
  const loadMessageAnchor = useCallback(async (messageId: string, targetChatId = activeChatIdRef.current, viewport?: ConversationViewport, commit?: UnreadLocatorCommit) => {
    if (!userId || !targetChatId) return
    const targetWindow = cache.history(targetChatId, viewport)
    const changed = commit ? await targetWindow.restoreAnchor(async () => ({ messages: commit.rows, hasNewer: !commit.reachedTail })) : await restoreChatHistoryAnchor(targetWindow, userId, messageId)
    if (changed) {
      const { hasNewer, messages } = targetWindow.getSnapshot()
      commitHistoryWindow(targetChatId, messages, !hasNewer)
    }
  }, [userId, cache, commitHistoryWindow])
  const markMessageVisible = useCallback((message: MessageItem) => {
    const chatId = message.chat_id
    if (!userId || !isAppActive() || !cache.isObserved(chatId)) return
    const receipts = cache.readReceipts(chatId)
    if (message.seq > 0 && !message.is_mine && !message.thread_root_id && !unreadNavigationRef.current?.ownsChat(chatId)
      && cache.rows(chatId).some((row) => row.id === message.id)) accountRef.current?.saw(chatId, message.seq)
    if (!message.to_user_ids?.includes(userId) || message.sender_user_id === userId
      || message.delivery_status === 'read' || receipts.has(message.id)) return
    receipts.add(message.id)
    void writeRead({ kind: 'receipt', chatId, messageId: message.id, readerUserId: userId }).catch((error: unknown) => {
      receipts.delete(message.id)
      storeLog.warn({ error, chatId }, 'message read receipt failed')
    })
  }, [cache, userId]) // Coming back to the window re-reports the seen rows (MessageList); never replay cached history.

  // 在线状态的属主是 agentPresenceStore,不是会话列表:**不同状态的两个属主**,不是一份状态两条路。
  useEffect(() => {
    if (!userId) return
    const stops = [subscribeAgentPresenceRosters(userId), subscribeAgentPresenceChanges(userId)]
    return () => { for (const stop of stops) stop() }
  }, [userId])

  const readChatWindow = useCallback((chatId: string) => {
    if (imRepositoryRef.current?.accountId === userId) seedCacheFromDisk(cache, imRepositoryRef.current, chatId)
    return cache.get(chatId)
  }, [cache, userId])
  const openMessageWindow = useCallback(async (chatId: string, observer: WindowObserver) => {
    const epoch = getMessageSnapshotEpoch(chatId)
    const current = () => !imRepositoryScope.disposed && epoch === getMessageSnapshotEpoch(chatId) && observer.current()
    return openConversationWindow({ chatId, userId: userId!, cache, getRepository: getImRepository, observer: { ...observer, current },
      commit: (rows, hasOlder) => { cache.establishTail(chatId, rows); cache.history(chatId).setHasOlder(hasOlder); applyFreshMessageSnapshot(chatId, rows, epoch) } })
  }, [applyFreshMessageSnapshot, cache, getImRepository, getMessageSnapshotEpoch, imRepositoryScope, userId])
  // One read and revision owner per observed chat, shared by every surface.
  startConversationRef.current = (chatId) => {
    if (!userId) return () => undefined
    let cancelled = false
    unreadNavigationRef.current?.beginChatOpen(chatId)
    cache.patchView(chatId, { openSettled: false, openCovered: false, loading: !cache.get(chatId)?.length })
    const ready = (error?: Error) => {
      if (cancelled) return
      cache.patchView(chatId, { openSettled: true, loading: false, ...error ? {} : { openCovered: true } })
      unreadNavigationRef.current?.finishChatOpen(chatId, error)
    }
    const stop = attachChatLine({
      userId, chatId, ready: getImRepository, noteCommittedMessages: inView,
      group: () => accountRef.current?.groupOf(chatId) ?? readableTopic.peekValue(chatId)?.source_chat_id ?? null, current: () => inView(chatId), threadRootId: () => cache.view(chatId).activeThreadRootId,
      setThreadMessages: (update) => setThreadMessagesFor(chatId, update), ...memberReadPorts(chatId),
      open: () => trackMessageRead(chatId, openMessageWindow(chatId, { current: () => !cancelled,
        painted: () => cache.patchView(chatId, { loading: false }), ready: () => ready() })),
      failed: (error) => {
        if (!isLifecycleCancellation(error)) console.error('[ChatStore] conversation line error', error)
        ready(error instanceof Error ? error : new Error(String(error)))
      },
    })
    return () => {
      cancelled = true
      bumpMessageSnapshotEpoch(chatId)
      stop()
      unreadNavigationRef.current?.cancelChatOpen(chatId, new Error(`Chat ${chatId} is no longer observed`))
    }
  }
  // ── Actions ────────────────────────────────────────────────────────────────
  const setActiveChatId = useCallback((id: string | null) => {
    if (activeChatIdRef.current === id) return
    activeChatIdRef.current = id
    setActiveChatIdState(id)
    if (!id) return
    readChatWindow(id)
    // 每个私聊、群都从这里打开;智能体会话从看管页的时间线打开(AgentWatchPage)。
    requestAlertPermissionOnce()
  }, [readChatWindow, setActiveChatIdState])

  onRemovedRef.current = (chatId) => {
    dropTextDraft(chatId)
    dropDraftAttachments(chatId) // @@@draft-attachment (#1872) - drop queued attachments alongside the draft
    if (activeChatIdRef.current === chatId) setActiveChatId(null)
  }

  const unreadNavigation = useChatUnreadStreamNavigation({ user, chatsRef, activeChatIdRef, getMessageSnapshotEpoch, setActiveChatId,
    isChatOpen: (id) => cache.isObserved(id), saw: (id, seq) => accountRef.current?.saw(id, seq), cancelChatOpenRef })
  unreadNavigationRef.current = unreadNavigation
  const { openUnreadChat, entryFor, openingFor, jumpToUnreadEntry } = unreadNavigation
  // @@@threads — 打开/关闭话题视图。传 rootId 打开并拉取该话题的 root+回复；传 null 回主时间线。
  const openThread = useCallback((rootId: string | null, chatId = activeChatIdRef.current) => {
    if (!chatId) return
    cache.patchView(chatId, { activeThreadRootId: rootId })
    if (!rootId || !userId) {
      setThreadMessagesFor(chatId, [])
      cache.patchView(chatId, { loadingThread: false }) // 关话题时清掉(防上一话题 fetch 在途时关闭→loading 卡 true)
      return
    }
    // @@@threads (#1196 Q2) — 开 thread 即标 root（ruling A）：乐观把主线该消息标 is_thread_root
    // → 立刻显 tanchor，不等首条回复；再持久化(mark_thread_root RPC，幂等 best-effort)。已是 root 则无副作用。
    setMessagesAndCache(
      (prev) => prev.map((m) => (m.id === rootId && !m.is_thread_root ? { ...m, is_thread_root: true } : m)),
      chatId,
    )
    void chatService.markThreadRoot(chatId, rootId).catch((err: unknown) => console.error('[ChatStore] markThreadRoot error', err))
    cache.patchView(chatId, { loadingThread: true })
    setThreadMessagesFor(chatId, [])
    void (async () => {
      try {
        const msgs = await fetchThreadMessages(chatId, rootId, userId, rows => { if (cache.isObserved(chatId) && cache.view(chatId).activeThreadRootId === rootId) setThreadMessagesFor(chatId, rows) })
        if (cache.isObserved(chatId) && cache.view(chatId).activeThreadRootId === rootId) setThreadMessagesFor(chatId, shown => withPendingRows(msgs, shown))
        markLatestThreadRead(chatId, rootId, msgs)
        outboxRef.current?.injectThreadOutboxRows(chatId, rootId) // #1762 洞③ 恢复的未决话题行注入
      } catch (err) {
        console.error('[ChatStore] openThread error', err)
      } finally {
        if (cache.view(chatId).activeThreadRootId === rootId) cache.patchView(chatId, { loadingThread: false })
      }
    })()
  }, [cache, userId, setMessagesAndCache, setThreadMessagesFor])
  const sendMessageToChat = useCallback(
    async (
      targetChatId: string,
      content: string,
      opts: SendMessageOptions = {},
      viewport?: ConversationViewport
    ) => {
      if (!targetChatId || !userId || (!content.trim() && !opts.annotations?.length)) return
      const targetChat = chatsRef.current.find((chat) => chat.id === targetChatId) ?? null
      const explicitToUserIds = opts.toUserIds?.length ? opts.toUserIds : null
      const isDirectChat = targetChat?.kind === 'dm'
      const toUserIds =
        explicitToUserIds ??
        (isDirectChat && targetChat.peer_user_id ? [targetChat.peer_user_id] : null)
      // #1554 Resolve an unknown DM peer in outbox.prepare; show the optimistic row now and fail delivery visibly.
      const resolveDmPeer = !toUserIds && isDirectChat

      // Share the optimistic/server UUID so realtime merge preserves identity and avoids remounts.
      const id = opts.clientMessageId ?? crypto.randomUUID()
      const threadRootId = opts.threadRootId ?? null
      const tempMsg: MessageItem = {
        id,
        chat_id: targetChatId,
        sender_user_id: userId,
        to_user_ids: toUserIds,
        // @@@whisper (#820) - optimistic whisper styling without waiting for the server echo
        is_whisper: !!opts.isWhisper,
        seq: -1,
        content: content.trim(),
        content_type: opts.contentType ?? 'text', ...(opts.annotations?.length ? { annotations: opts.annotations } : {}),
        ...optimisticReplyFields(cache.rows(targetChatId), opts.replyToMessageId ?? null), // @@@2015 乐观回复带全引用预览,回声前空名会触发 #1624
        thread_root_id: threadRootId,
        is_thread_root: !!opts.isThreadRoot, // @@@threads (#1531) 乐观显 tanchor，不等 openThread 异步补
        retracted_at: null,
        created_at: new Date().toISOString(),
        reactions: [],
        is_mine: true,
        delivered: false,
        delivery_status: null,
        local_send_state: 'sending',
      }

      // @@@threads (#957) — 话题内消息带 thread_root_id，getMessages 会把它从主时间线过滤掉，
      // 故乐观更新落 threadMessages（而非主线，避免闪一下又消失）。主线消息走原乐观追加。
      if (threadRootId) {
        setThreadMessagesFor(targetChatId, (prev) => [...prev, tempMsg])
      } else {
        // C3 发送把窗口钉回底部:含尾的窗口立即恢复跟尾(确认行按尾巴接上,不被当成窗口外丢掉);
        // 离尾的历史段先拉最新页(页里保留这条乐观行及其确认行)。已在拉就不重开。
        const targetWindow = cache.history(targetChatId, viewport)
        if (!targetWindow.followForSend() && targetWindow.getSnapshot().loading !== 'latest') {
          void loadHistoryPage('latest', targetChatId, viewport).catch((error: unknown) => storeLog.error({ error }, 'pin to latest on send failed'))
        }
        setMessagesAndCache((prev) => [...prev, tempMsg], targetChatId)
      }

      // @@@send-outbox (#1762/#1941) — enqueue resolves before delivery; outbox/onSent owns retries, failures and recovery.
      try {
        await outboxRef.current!.enqueue({
          id, chatId: targetChatId, senderUserId: userId, content: content.trim(),
          toUserIds, replyToMessageId: opts.replyToMessageId ?? null,
          threadRootId, isThreadRoot: !!opts.isThreadRoot, isWhisper: !!opts.isWhisper,
          resolveDmPeer, beforeDeliver: opts.beforeDeliver, submittedAt: opts.submittedAt, dependsOn: opts.dependsOn, contentType: opts.contentType, annotations: opts.annotations,
        })
      } catch (error) {
        if (threadRootId) {
          setThreadMessagesFor(targetChatId, (prev) => prev.filter((message) => message.id !== id))
        } else {
          setMessagesAndCache((prev) => prev.filter((message) => message.id !== id), targetChatId)
        }
        throw error
      }
      // 侧栏预览不在入队时乐观写:丢弃无法回滚会让列表永远展示已丢弃文本(#1762 评审[10]);
      // 预览唯一写点 = wiring.onSent(送达后)。
      // @@@threads (#1531) — await root delivery before opening replies; failures still throw for composer rollback/toast.
      if (opts.isThreadRoot) await outboxRef.current!.outbox.delivered(id)
      // @@@threads (#957) — 返回消息 id,供「新建话题」首条发完后 openThread(它) 进入话题。
      return id
    },
    [userId, chatsRef, cache, setThreadMessagesFor, setMessagesAndCache, loadHistoryPage],
  )

  const outboxActions = useMemo(() => bindOutboxActions(outboxRef, userId), [userId])

  // A reaction is the person's wish, shown at once and sent through the outbox; its confirmation re-reads the counts.
  const toggleReaction = useCallback(async (messageId: string, emoji: string, chatId = activeChatIdRef.current) => {
    if (!userId || !chatId) return
    const wish = wishReaction(messageId, emoji, cache.rows(chatId) ?? [], cache.view(chatId).threadMessages)
    setMessagesAndCache((rows) => rows.map(wish.apply), chatId); setThreadMessagesFor(chatId, (rows) => rows.map(wish.apply))
    await enqueueReaction({ chatId, messageId, userId, emoji, on: wish.on }, wish.reactions)
  }, [cache, setMessagesAndCache, setThreadMessagesFor, userId])
  // The confirmed counts come back on the conversation's channel (a reaction is an event of its message).
  useEffect(() => registerReactions(), [])

  const createGroupChat = useGroupCreation({ userId, opened: upsertChat, toast })

  const removeMessage = useCallback((messageId: string, chatId = activeChatIdRef.current) => {
    if (chatId) setMessagesAndCache((rows) => rows.filter((row) => row.id !== messageId), chatId)
  }, [setMessagesAndCache])
  const deleteMessage = useCallback(async (messageId: string, targetChatId = activeChatIdRef.current) => {
    if (targetChatId) invalidateMessageSnapshots(targetChatId)
    if (outboxRef.current?.outbox.has(messageId)) {
      await outboxRef.current.outbox.discard(messageId)
      return
    }
    if (!userId || !targetChatId) throw new Error('Deleting a message requires an open conversation')
    await chatService.deleteMessage(messageId, targetChatId, userId)
    invalidateMessageSnapshots(targetChatId)
    setThreadMessagesFor(targetChatId, rows => rows.filter(row => row.id !== messageId))
    announceMessageGone(targetChatId, undefined, { accountId: userId, messageId })
  }, [invalidateMessageSnapshots, setThreadMessagesFor, userId])

  const appendMessage = useCallback((msg: MessageItem) => {
    // @@@threads (#1114) — route replies only to their open thread; realtime owns reply counts, mainline stays separate.
    if (msg.thread_root_id) {
      if (cache.getHistory(msg.chat_id) && cache.view(msg.chat_id).activeThreadRootId === msg.thread_root_id) {
        setThreadMessagesFor(msg.chat_id, (prev) => upsertMessageById(prev, msg))
      }
      return
    }
    // @@@prev-bleed-root (#621) — setMessagesAndCache writes only msg.chat_id, including off-screen chats.
    // A settled row whose seq skips past the window is no hole: rows other streams or senders took between arrive through
    // the contiguous account revision log and the message store publishes them into this window.
    setMessagesAndCache((prev) => upsertMessageById(prev, msg), msg.chat_id)
  }, [cache, setMessagesAndCache, setThreadMessagesFor])

  const sendAttachmentsToChat = useCallback(async (chatId: string | null, files: File[], opts: SendAttachmentOptions = {}, viewport?: ConversationViewport) => {
    if (!files.length) return undefined
    if (!chatId || !userId) throw new Error(i18n.t('composer.attachmentContextMissing', { ns: 'messaging' }))
    const chat = chatsRef.current.find((row) => row.id === chatId)
    const toUserIds = opts.toUserIds?.length ? opts.toUserIds
      : chat?.kind === 'dm' && chat.peer_user_id ? [chat.peer_user_id] : null
    if (!opts.threadRootId) {
      if (!cache.history(chatId, viewport).followForSend()) await loadHistoryPage('latest', chatId, viewport)
    }
    return sendAttachmentBatch({ ...opts, files, chatId, senderId: userId, toUserIds, appendMessage, outbox: outboxRef.current! })
  }, [userId, chatsRef, appendMessage, cache, loadHistoryPage])

  const pinChat = useCallback(async (chatId: string, pinned: boolean) => (await openAccount()).set(chatId, { is_pinned: pinned }), [openAccount])
  const setChatNotificationLevel = useCallback(async (chatId: string, level: NotificationLevel) =>
    (await openAccount()).set(chatId, { notification_level: level }), [openAccount])
  const setAlias = useCallback<ChatContextValue['setAlias']>((of, alias) => { accountRef.current?.named(of, alias) }, [])
  const markRead = useCallback(async (chatId: string, seq: number) => (await openAccount()).markRead(chatId, seq), [openAccount])

  const { chats: listedChats, hideConversation } = useLocalConversationHiding(userId, chats)
  /** Dissolves a group or deletes a topic, for everybody. A dissolution is told before the row leaves (my agents of it show on their own). */
  const deleteChat = useCallback(async (chatId: string) => {
    const account = await openAccount()
    const kind = chatsRef.current.find((chat) => chat.id === chatId)?.kind
    const listV = await (kind === 'topic' ? topicService.archiveTopic(chatId) : chatService.archiveChat(chatId))
    if (imRepositoryScope.disposed) return // an answer for the account this was, not for whoever comes next
    if (kind === 'group') noteGroupArchived(chatId, true)
    account.left(chatId, 'archived', listV)
  }, [openAccount, imRepositoryScope])
  // #901 退出群聊:共同 RPC 确认移除本人席位后,这一行才离开列表。
  const leaveGroup = useCallback(async (chatId: string) => {
    if (!userId) throw new Error('Not authenticated')
    const account = await openAccount()
    account.left(chatId, 'left', await chatService.removeGroupMember(chatId, userId))
  }, [openAccount, userId])
  // ── Dock / 托盘角标:与通知同一把尺 —— 群与话题只算叫到你的；列表内仍安静显示全部未读 ──────
  useEffect(() => {
    if (!platform.capabilities.badge) return
    platform.setBadge(listedChats.reduce((sum, c) => sum + chatAttention(c).askingYou, 0))
  }, [listedChats])

  const conversationActions = useCallback<ChatConversationAccess['actions']>((chatId, viewport = {}) => ({
    sendAttachments: (files, options) => {
      if (chatId) setFollowingTail(chatId, viewport, true)
      return sendAttachmentsToChat(chatId, files, options, viewport)
    },
    sendMessage: (content, options) => {
      if (!chatId) return Promise.resolve(undefined)
      setFollowingTail(chatId, viewport, true)
      return sendMessageToChat(chatId, content, options, viewport)
    },
    toggleReaction: (id, emoji) => toggleReaction(id, emoji, chatId),
    refreshMessages: (target = chatId ?? undefined) => refreshMessages(target),
    loadOlderMessages: () => loadHistoryPage('older', chatId, viewport), loadNewerMessages: () => loadHistoryPage('newer', chatId, viewport),
    loadMessageAnchor: (id, commit) => loadMessageAnchor(id, chatId, viewport, commit), returnToLatestMessages: () => loadHistoryPage('latest', chatId, viewport),
    markMessageVisible,
    removeMessage: (id) => removeMessage(id, chatId),
    deleteMessage: (id) => deleteMessage(id, chatId), appendMessage, openThread: (rootId) => openThread(rootId, chatId),
    openUnreadChat, unreadEntry: entryFor(chatId), unreadOpening: openingFor(chatId),
    jumpToUnreadEntry: (viewport) => jumpToUnreadEntry(chatId, viewport),
  }), [setFollowingTail, sendAttachmentsToChat, sendMessageToChat, toggleReaction, refreshMessages, loadHistoryPage, loadMessageAnchor,
    markMessageVisible, removeMessage, deleteMessage, appendMessage, openThread, openUnreadChat, entryFor, openingFor, jumpToUnreadEntry])
  const conversations = useMemo<ChatConversationAccess>(() => ({
    read: (id, viewport) => {
      readChatWindow(id)
      return cache.view(id, viewport)
    },
    subscribe: subscribeChatWindow,
    actions: conversationActions, setFollowingTail, errorOf: messageReadFailureOf,
  }), [cache, readChatWindow, subscribeChatWindow, conversationActions, setFollowingTail, messageReadFailureOf])
  const line = useChatLine(activeChatId, conversations, chats)
  messagesRef.current = line.messages
  loadingMessagesRef.current = line.loadingMessages
  hasMoreOlderRef.current = line.hasMoreOlder
  activeThreadRootIdRef.current = line.activeThreadRootId
  outboxDepsRef.current = { setMessagesAndCache, setThreadMessages: (update, id) => setThreadMessagesFor(id, update), toast, appendMessage }

  return (
    <ChatStoreProvider
      value={{
        getImRepository,
        subscribeAccountRevision, conversations,
        identitiesById, profilesById,
        chats: listedChats,
        activeChatId,
        ...line,
        loadingChats: !chatsLoad.read && chatsLoad.state === 'loading', chatsLoadFailed: chatsLoad.state === 'failed', chatsRead: chatsLoad.read,
        setActiveChatId,
        sendMessageToChat,
        sendAttachmentsToChat,
        ...outboxActions,
        refreshChats, readChatRows,
        createGroupChat,
        upsertChat,
        pinChat,
        deleteChat,
        hideConversation,
        leaveGroup,
        setChatNotificationLevel,
        setAlias, markRead,
        ...textDraftContext,
        ...draftMentionContext, ...draftQuoteContext, ...draftWhisperContext,
        ...draftAttachmentContext,
      }}
    >
      {children}
    </ChatStoreProvider>
  )
}
