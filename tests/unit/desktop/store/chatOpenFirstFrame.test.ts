// @vitest-environment jsdom
// 打开一条会话的第一帧:盘上有这条会话的窗时,选中后**第一次提交**就带着它(不先挂骨架、再卸骨架挂列表);
// 重选当前会话不换视图版本(视图版本是消息列表的 key,一换整个列表重挂、滚动位置重置)。
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, createElement, useLayoutEffect } from 'react'
import { chat, deferred, displayIdentity, message, createReactHarness, renderWithAppProviders, WAIT } from '../../../support/testHarness'
import { awaitFact } from '../../../support/awaitFact'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { ChatContextValue } from '../../../../apps/desktop/src/store/chatContext'
const msgA1: MessageItem = message({ id: 'msgA1', chat_id: 'chatA', sender_user_id: 'a1', content: 'hello from A' })
const msgB1: MessageItem = message({ id: 'msgB1', chat_id: 'chatB', sender_user_id: 'b1', content: 'hello from B' })
const chatA = chat({ id: 'chatA', kind: 'dm', name: 'Agent A' })
const chatB = chat({ id: 'chatB', kind: 'dm', name: 'Agent B' })
let network = deferred<void>()
let messagesByChat: Record<string, MessageItem[]> = { chatA: [msgA1], chatB: [msgB1] }
const { openImRepositoryMock, revisionListeners, revisionCoordinatorMock, coordinatorFactory, shell, channelListeners } = vi.hoisted(() => ({
  /** The realtime topics' listeners, `topic|event` → each subscription's listener. */
  channelListeners: new Map<string, Set<(payload: unknown) => void>>(),
  coordinatorFactory: vi.fn(),
  shell: { native: false, channelReady: true, visibleChat: null as string | null, foreground: new EventTarget(),
    notificationState: 'granted' as 'granted' | 'prompt', askNotifications: vi.fn(async () => 'granted' as const) },
  openImRepositoryMock: vi.fn(),
  revisionListeners: new Map<string, Set<(operations: readonly unknown[]) => void | Promise<void>>>(),
  revisionCoordinatorMock: {
    start: vi.fn(), stop: vi.fn(), wake: vi.fn(), resume: vi.fn(), back: vi.fn(), whenIdle: vi.fn().mockResolvedValue(undefined),
    subscribe: vi.fn((events: string | readonly string[], listener: (operations: readonly unknown[]) => void | Promise<void>) => {
      const claimed = typeof events === 'string' ? [events] : [...events]
      for (const event of claimed) {
        let listeners = revisionListeners.get(event)
        if (!listeners) revisionListeners.set(event, listeners = new Set())
        listeners.add(listener)
      }
      return () => { for (const event of claimed) revisionListeners.get(event)?.delete(listener) }
    }),
  },
}))
vi.mock('../../../../apps/desktop/src/lib/onScreenChat', async (original) => ({
  ...await original<typeof import('../../../../apps/desktop/src/lib/onScreenChat')>(),
  chatOnScreen: () => shell.visibleChat,
}))
vi.mock('../../../../apps/desktop/src/platform', async (original) => {
  const actual = await original<typeof import('../../../../apps/desktop/src/platform')>()
  return { ...actual, platform: { ...actual.platform,
    get kind() { return shell.native ? 'capacitor' : 'web' },
    systemPermissions: ['notifications'],
    checkSystemPermission: async () => shell.notificationState,
    requestSystemPermission: shell.askNotifications,
    subscribeAppForeground: (listener: () => void) => {
      shell.foreground.addEventListener('foreground', listener)
      return () => shell.foreground.removeEventListener('foreground', listener)
    },
  } }
})
import { createChatProjectionStub, chatProjectionModuleStub } from '../../../support/chatProjectionStub'
// @@@chat-projection — 会话列表只有一个属主:冷启与增量都走投影 ⇒ 测试在**投影这一个缝**上
const projectionStub = createChatProjectionStub()
vi.mock('../../../../apps/desktop/src/lib/chatProjection', () => chatProjectionModuleStub(() => projectionStub))
vi.mock('../../../../apps/desktop/src/lib/chat', () => ({
  chatService: {
    getMessages: vi.fn(async (chatId: string) => { await network.promise; return messagesByChat[chatId] ?? [] }),
    getThreadMessages: vi.fn(async (): Promise<MessageItem[]> => []),
    markThreadRoot: vi.fn(async () => {}),
    markRead: vi.fn(async () => {}),
    sendMessage: vi.fn(async () => {}),
    getMessageById: vi.fn(async () => null),
    fetchMessageOverlays: vi.fn(async () => new Map()),
    getOtherMembersReadSeqs: vi.fn(async () => ({})),
    archiveChat: vi.fn(async () => '1'),
    removeGroupMember: vi.fn(async (): Promise<string | null> => '2'),
    deleteMessage: vi.fn(async () => {}),
    toggleReaction: vi.fn(async () => {}),
    createGroupChat: vi.fn(async () => { throw new Error('noop') }),
    _callCountsBySource: {} as Record<string, number>,
  },
}))
vi.mock('../../../../apps/desktop/src/lib/topics', () => ({ topicService: { archiveTopic: vi.fn(async () => '1') } }))
// open_chat stands on the same network gate and the same rows as the page reads: it answers the conversation's rows
// (the stored tail through the latest one) and lands them in the store as the real reader does.
vi.mock('../../../../apps/desktop/src/lib/conversationReads', async () => {
  const { chatService } = await import('../../../../apps/desktop/src/lib/chat')
  const { ingestMessages } = await import('../../../../apps/desktop/src/lib/messageIngest')
  return {
    conversationEventsSince: vi.fn(async () => ({ events: [], truncated: false })),
    refreshStoredRange: vi.fn(async () => {}),
    openConversation: vi.fn(async (viewerId: string, chatId: string) => {
      const rows = await chatService.getMessages(chatId, viewerId, 'initialLoad', 30)
      const latest = Math.max(0, ...rows.map(row => row.seq))
      await ingestMessages(viewerId, { writes: rows.map(message => ({ type: 'put' as const, message })),         // As the real answer: a full page reaches back to its oldest row, a short one to the start.
        ranges: latest ? [{ chatId, threadRootId: null, fromSeq: rows.length < 30 ? 1 : Math.min(...rows.map(row => row.seq)), toSeq: latest, ev: latest }] : [] })
      return { ev: latest, latestSeq: latest, room: { roster: 0, settings: 0, sessions: 0, announcements: 0 },
        reads: await chatService.getOtherMembersReadSeqs(chatId, viewerId) }
    }),
  }
})
// The connection owner (@@@connection-owner): the test says when the link is back and when a channel stands.
const owner = vi.hoisted(() => ({ link: new Set<(link: 'up' | 'down') => void>(), channel: new Set<(topic: string, state: string) => void>(), back: new Set<() => void>() }))
vi.mock('../../../../apps/desktop/src/lib/connection/connectionOwner', () => ({
  linkUp: () => true,
  currentLink: () => 'up',
  onLink: (listener: (link: 'up' | 'down') => void) => { owner.link.add(listener); return () => owner.link.delete(listener) },
  onChannel: (listener: (topic: string, state: string) => void) => { owner.channel.add(listener); return () => owner.channel.delete(listener) },
  noteChannel: () => undefined,
  channelState: () => undefined,
  onBack: (listener: () => void) => { owner.back.add(listener); return () => owner.back.delete(listener) },
  onWave: () => () => undefined,
}))
vi.mock('../../../../apps/desktop/src/lib/realtimeChannel', () => ({
  subscribePrivateUserEventBus: vi.fn(() => ({ userId: 'test-user', eventName: 'message_created', listenerId: 1 })),
  unsubscribePrivateUserEventBus: vi.fn(),
  // The server answers every join at once.
  subscribePrivateTopic: vi.fn((topic: string, eventName: string, onEvent: (payload: unknown) => void, options?: { onSubscribed?: () => void }) => {
    const key = `${topic}|${eventName}`
    if (!channelListeners.has(key)) channelListeners.set(key, new Set())
    channelListeners.get(key)!.add(onEvent)
    if (shell.channelReady && options?.onSubscribed) queueMicrotask(options.onSubscribed)
    return { topic, eventName, listenerId: 1, key, onEvent }
  }),
  unsubscribePrivateTopic: vi.fn((handle: { key: string; onEvent: (payload: unknown) => void }) => { channelListeners.get(handle.key)?.delete(handle.onEvent) }),
  unsubscribeAuthenticatedRealtimeChannel: vi.fn(),
}))
vi.mock('../../../../apps/desktop/src/lib/imRepository', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../apps/desktop/src/lib/imRepository')>()
  return { ...actual, openImRepository: openImRepositoryMock }
})
// #5649 只替换 coordinator 工厂,payload 读取器(readRevisionResourceKey / readMessageCreatedRevision …)用真实现:
// 它们是纯函数,复制一份假的只会在事件多带一个键时悄悄落后于真实现。
vi.mock('../../../../apps/desktop/src/lib/accountRevisionCoordinator', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../apps/desktop/src/lib/accountRevisionCoordinator')>()),
  createAccountRevisionCoordinator: (...args: unknown[]) => { coordinatorFactory(...args); return revisionCoordinatorMock },
}))
// 消息窗落盘会顺带补发送者身份;这里不连网。
const readPeople = vi.hoisted(() => vi.fn(async (_ids: readonly string[]): Promise<unknown[]> => []))
vi.mock('../../../../apps/desktop/src/lib/identityReadAdapter', () => ({ readDisplayIdentities: readPeople }))
vi.mock('../../../../apps/desktop/src/lib/supabaseAccountRevisionSource', () => ({
  createSupabaseAccountRevisionSource: () => ({}),
}))
vi.mock('../../../../apps/desktop/src/lib/chatUnreadLocatorMessages', () => ({
  getUnreadLocatorWindow: async () => ({ anchorRows: [msgA1], forwardRows: [], reachedTail: true, tailSeq: 1 }),
}))
vi.mock('../../../../apps/desktop/src/lib/readWriter', async (original) => ({
  ...await original<typeof import('../../../../apps/desktop/src/lib/readWriter')>(), writeRead: vi.fn(async () => {}),
}))
const uploads = vi.hoisted(() => ({ declare: vi.fn(), commit: vi.fn() }))
vi.mock('../../../../apps/desktop/src/lib/attachmentsEndpoint', async original => ({ ...await original<typeof import('../../../../apps/desktop/src/lib/attachmentsEndpoint')>(), attachmentsEndpoint: async () => ({}) }))
vi.mock('../../../../apps/desktop/src/lib/attachmentServer', () => ({ attachmentsEndpoint: async () => ({}) }))
vi.mock('@gugu/core/cloud/attachmentsApi', async original => ({ ...await original<typeof import('@gugu/core/cloud/attachmentsApi')>(), declareAttachment: uploads.declare, commitAttachment: uploads.commit,
  // A send is its files in order, each committed as one.
  sendAttachments: async (endpoint: unknown, _route: 'commit', files: unknown[]) => { const rows = []; for (const file of files) rows.push(await uploads.commit(endpoint, file)); return rows } }))
const { ChatProvider } = await import('../../../../apps/desktop/src/store/chat')
const { useChatStore } = await import('../../../../apps/desktop/src/store/chatContext')
const { useChatConversation } = await import('../../../../apps/desktop/src/store/useChatConversation')
const { conversationOpened } = await import('../../../../apps/desktop/src/lib/conversationChannel')
const { chatService } = await import('../../../../apps/desktop/src/lib/chat')
const { openConversation, conversationEventsSince } = await import('../../../../apps/desktop/src/lib/conversationReads')
const { topicService } = await import('../../../../apps/desktop/src/lib/topics')
const { createMemoryLocalSyncDb } = await import('../../../../apps/desktop/src/lib/localSyncDb')
const { ingestMessages, readMessagePage } = await import('../../../../apps/desktop/src/lib/messageIngest')
// Seeds go through the message store's own entry: a page (no revision) or an account arrival (a revision).
const seed = (rows: MessageItem[]) => ingestMessages('user1', { writes: rows.map(message => ({ type: 'put' as const, message })) })
/**
 * A new message on its conversation's channel, numbered by its seq (the mocked open answers ev = the latest seq).
 * It is delivered, not landed: the row reaches the store through its write queue, whose IndexedDB steps run on
 * setImmediate, so a test that reads the landed state waits for it.
 */
const arrive = async (item: MessageItem) => {
  const row = { reactions: [], deliveries: [], delivery_blocks: [], deleted_at: null, ...item, ev: item.seq }
  for (const listener of channelListeners.get(`chat:${item.chat_id}|message`) ?? []) listener({ ev: item.seq, row })
  await new Promise(resolve => setTimeout(resolve, 0))
}
const { clearMessageWindows, initializeMessageWindows } = await import('../../../../apps/desktop/src/lib/messageWindows')
const storedSeqs = async (chatId: string) => (await readMessagePage('user1', { chatId, limit: 500 })).rows.map(row => row.seq)

type Frame = Pick<ChatContextValue, 'activeChatId' | 'messages' | 'loadingMessages' | 'messageWindow' | 'memberReadSeqs'>
const frames: Frame[] = []
let sharedAccess: ChatContextValue['conversations']
function Probe() {
  sharedAccess = useChatStore('conversations').conversations
  const { activeChatId, messages, loadingMessages, messageWindow, memberReadSeqs } = useChatStore('activeChatId', 'messages', 'loadingMessages', 'messageWindow', 'memberReadSeqs')
  // 记**提交了的**帧(layout 阶段),不是渲染尝试:提交了的才会被画出来。
  useLayoutEffect(() => { frames.push({ activeChatId, messages, loadingMessages, messageWindow, memberReadSeqs }) })
  return null
}
let select: (id: string | null) => void = () => { throw new Error('store not mounted') }
let listActions: Pick<ChatContextValue, 'chats' | 'deleteChat' | 'leaveGroup'>
let followCurrent: ChatContextValue['setFollowingTail']
function Selector() {
  select = useChatStore('setActiveChatId').setActiveChatId
  listActions = useChatStore('chats', 'deleteChat', 'leaveGroup')
  followCurrent = useChatStore('setFollowingTail').setFollowingTail
  return null
}
let repository: import('../../../../apps/desktop/src/lib/imRepository').AccountImRepository

const scopedLines = new Map<string, ReturnType<typeof useChatConversation>>()
const scopedFrames: { chatId: string; ids: string[] }[] = []
function ScopedProbe({ chatId }: { chatId: string }) {
  const { conversations } = useChatStore('conversations')
  const line = useChatConversation(chatId, conversations)
  scopedLines.set(chatId, line)
  useLayoutEffect(() => { scopedFrames.push({ chatId, ids: line.messages.map((row) => row.id) }) })
  return null
}
async function mount(extra?: import('react').ReactNode) {
  const harness = createReactHarness()
  await renderWithAppProviders(harness, createElement(ChatProvider, null, createElement(Probe), createElement(Selector), extra), { auth: { id: 'user1' } })
  // 仓库打开 = 冷启那一发已落地(会话列表出来了)。
  await vi.waitFor(() => { expect(openImRepositoryMock).toHaveBeenCalled() }, WAIT)
  await act(async () => { await Promise.resolve() })
  frames.length = 0
  return harness
}
const framesOf = (chatId: string) => frames.filter((frame) => frame.activeChatId === chatId)

describe('打开会话的第一帧', () => {
  beforeEach(async () => {
    // Each case starts on a fresh IndexedDB (tests/support/setup); the in-memory windows over it start fresh too.
    clearMessageWindows('user1')
    initializeMessageWindows('user1')
    shell.native = false
    shell.channelReady = true
    vi.mocked(openConversation).mockClear()
    shell.visibleChat = null
    shell.foreground = new EventTarget()
    coordinatorFactory.mockClear()
    vi.mocked(topicService.archiveTopic).mockReset().mockResolvedValue('1')
    vi.mocked(chatService.archiveChat).mockClear()
    network = deferred<void>()
    vi.mocked(chatService.getMessages).mockClear().mockImplementation(async (id) => { await network.promise; return messagesByChat[id] ?? [] })
    vi.mocked(chatService.getMessageById).mockResolvedValue(null)
    scopedFrames.length = 0
    scopedLines.clear()
    messagesByChat = { chatA: [msgA1], chatB: [msgB1] }
    revisionListeners.clear()
    projectionStub.reset()
    projectionStub.rows = [chatA, chatB]
    const actual = await vi.importActual<typeof import('../../../../apps/desktop/src/lib/imRepository')>('../../../../apps/desktop/src/lib/imRepository')
    repository = await actual.openImRepository('user1', { adapter: createMemoryLocalSyncDb() })
    openImRepositoryMock.mockReset()
    openImRepositoryMock.mockResolvedValue(repository)
  })

  it('retrying a failed first read also resumes live messages without leaving the chat', async () => {
    network.resolve()
    vi.mocked(chatService.getMessages).mockRejectedValueOnce(new Error('REST request timed out'))
    const harness = await mount(createElement(ScopedProbe, { chatId: 'chatA' }))
    try {
      await vi.waitFor(() => expect(scopedLines.get('chatA')!.messagesError?.message).toBe('REST request timed out'), WAIT)
      await act(async () => { await scopedLines.get('chatA')!.refreshMessages() })
      await vi.waitFor(() => expect(scopedLines.get('chatA')!.messages.map(row => row.id)).toEqual(['msgA1']), WAIT)
      for (const seq of [2, 3, 4]) {
        const next = message({ id: `after-retry-${seq}`, chat_id: 'chatA', seq, sender_user_id: 'a1', content: `after retry ${seq}` })
        await act(async () => { await arrive(next) })
        await vi.waitFor(() => expect(scopedLines.get('chatA')!.messages.some(row => row.id === next.id)).toBe(true), WAIT)
      }
      expect(scopedLines.get('chatA')!.messagesError).toBeNull()
    } finally { await harness.cleanup() }
  })

  it('a reader outside the provider opens the repository again after the first open failed', async () => {
    network.resolve()
    // A fresh account, opened by the real opener: the first open fails reading the local store, the next one opens.
    const actual = await vi.importActual<typeof import('../../../../apps/desktop/src/lib/imRepository')>('../../../../apps/desktop/src/lib/imRepository')
    const failing = { ...createMemoryLocalSyncDb(), loadAccount: async () => { throw new Error('REST request timed out after 30000 ms') } }
    openImRepositoryMock.mockReset()
    openImRepositoryMock.mockImplementation((accountId: string) =>
      actual.openImRepository(accountId, { adapter: openImRepositoryMock.mock.calls.length === 1 ? failing : createMemoryLocalSyncDb() }))
    const { openedImRepository } = await import('../../../../apps/desktop/src/lib/imRepository')
    const harness = createReactHarness()
    await renderWithAppProviders(harness, createElement(ChatProvider, null, createElement(Probe)), { auth: { id: 'user2' } })
    try {
      await vi.waitFor(() => expect(openImRepositoryMock).toHaveBeenCalled(), WAIT)
      await act(async () => { await openImRepositoryMock.mock.results[0]!.value.catch(() => undefined) })
      // What a read model's retry does (the contacts replicas await this): the provider opens again, and it opens.
      const reader = Promise.race([openedImRepository('user2'), new Promise<never>((_, reject) => setTimeout(() => reject(new Error('reader still waiting')), 2000))])
      await expect(reader).resolves.toMatchObject({ accountId: 'user2' })
      expect(openImRepositoryMock.mock.calls.length).toBeGreaterThanOrEqual(2)
    } finally { await harness.cleanup() }
  })

  it('refreshes a cached topic with a bounded page while its realtime subscription is pending', async () => {
    shell.channelReady = false
    network.resolve()
    await seed([msgA1])
    const harness = await mount(createElement(ScopedProbe, { chatId: 'chatA' }))
    try {
      // Opened with the link not down: read at once, not behind the join (@@@back-read's conversation moment).
      await vi.waitFor(() => expect(vi.mocked(openConversation)).toHaveBeenCalledTimes(1), WAIT)
      const next = message({ id: 'topic-page-2', chat_id: 'chatA', seq: 2 })
      messagesByChat.chatA = [msgA1, next]
      await act(async () => { await scopedLines.get('chatA')!.refreshMessages() })
      expect(chatService.getMessages).toHaveBeenCalledWith('chatA', 'user1', 'initialLoad', 30)
      expect(scopedLines.get('chatA')!.messages.map(row => row.id)).toEqual(['msgA1', 'topic-page-2'])
      expect(openConversation).toHaveBeenCalledTimes(1)
    } finally { await harness.cleanup() }
  })

  it('refreshes with a bounded page when the first open has painted rows but still owes its cursor', async () => {
    const firstReads = deferred<Record<string, number>>()
    vi.mocked(chatService.getOtherMembersReadSeqs).mockReturnValueOnce(firstReads.promise)
    network.resolve()
    const harness = await mount(createElement(ScopedProbe, { chatId: 'chatA' }))
    try {
      await vi.waitFor(() => expect(scopedLines.get('chatA')!.messages.map(row => row.id)).toEqual(['msgA1']), WAIT)
      expect(openConversation).toHaveBeenCalledTimes(1)
      vi.mocked(chatService.getMessages).mockClear()
      await act(async () => {
        const refresh = scopedLines.get('chatA')!.refreshMessages()
        firstReads.resolve({})
        await refresh
      })
      expect(chatService.getMessages).toHaveBeenCalledWith('chatA', 'user1', 'initialLoad', 30)
      expect(openConversation).toHaveBeenCalledTimes(1)
    } finally {
      firstReads.resolve({})
      await harness.cleanup()
    }
  })

  it('coming back (the owner\'s back) catches up the open channel, the events channel standing resumes the journal, a foreground does neither', async () => {
    shell.native = true
    network.resolve()
    const harness = await mount()
    const scheduling = coordinatorFactory.mock.calls[0]?.[3] as import('../../../../apps/desktop/src/lib/accountRevisionRuntime').AccountRevisionScheduling
    const settled = () => scheduling.beforeRequest(new AbortController().signal)
    try {
      await act(async () => { select('chatA') })
      shell.visibleChat = 'chatA'
      act(() => followCurrent(true))
      await vi.waitFor(() => expect(framesOf('chatA').at(-1)?.messages.map(row => row.id)).toEqual(['msgA1']), WAIT)
      await settled()
      vi.mocked(chatService.getMessages).mockClear()
      vi.mocked(conversationEventsSince).mockClear()
      revisionCoordinatorMock.resume.mockClear()
      revisionCoordinatorMock.wake.mockClear()
      await act(async () => { window.dispatchEvent(new Event('gugu:ios-push-reconcile')) })
      expect(revisionCoordinatorMock.wake).toHaveBeenCalledTimes(1)
      expect(revisionCoordinatorMock.resume).not.toHaveBeenCalled()
      expect(conversationEventsSince).not.toHaveBeenCalled()
      await act(async () => { shell.foreground.dispatchEvent(new Event('foreground')); window.dispatchEvent(new Event('online')) })
      expect(revisionCoordinatorMock.resume, 'focus and raw online are not the owner\'s link').not.toHaveBeenCalled()
      expect(conversationEventsSince).not.toHaveBeenCalled()
      // Coming back reads what does not need the socket at once: the open conversation's events and the account drain.
      await act(async () => { owner.back.forEach((listener) => listener()) })
      expect(conversationEventsSince).toHaveBeenCalledTimes(1)
      expect(revisionCoordinatorMock.back).toHaveBeenCalledTimes(1)
      expect(revisionCoordinatorMock.resume).not.toHaveBeenCalled()
      await act(async () => { owner.channel.forEach((listener) => listener('gugu:user:user1:events', 'stood')) })
      expect(revisionCoordinatorMock.resume).toHaveBeenCalledTimes(1)
      await settled()
      // The conversation catches up from its event number and keeps the current message window.
      expect(chatService.getMessages).not.toHaveBeenCalled()
      expect(framesOf('chatA').at(-1)?.messages.map(row => row.id)).toEqual(['msgA1'])
    } finally { await harness.cleanup() }
    window.dispatchEvent(new Event('gugu:ios-push-reconcile'))
    owner.back.forEach((listener) => listener())
    owner.channel.forEach((listener) => listener('gugu:user:user1:events', 'stood'))
    expect(revisionCoordinatorMock.wake).toHaveBeenCalledTimes(1)
    expect([revisionCoordinatorMock.back.mock.calls.length, revisionCoordinatorMock.resume.mock.calls.length]).toEqual([1, 1])
    expect(conversationEventsSince).toHaveBeenCalledTimes(1)
  })

  it('preserves an older reading window on native resume instead of replacing it with the tail', async () => {
    shell.native = true
    network.resolve()
    const harness = await mount()
    try {
      await act(async () => { select('chatA') })
      shell.visibleChat = 'chatA'
      act(() => followCurrent(false))
      await act(async () => { await Promise.resolve() })
      vi.mocked(chatService.getMessages).mockClear()
      const before = framesOf('chatA').at(-1)?.messages
      await act(async () => { shell.foreground.dispatchEvent(new Event('foreground')) })
      expect(chatService.getMessages).not.toHaveBeenCalled()
      expect(framesOf('chatA').at(-1)?.messages).toEqual(before)
    } finally { harness.cleanup() }
  })

  it('does not fetch a selected IM chat hidden behind another native surface on resume', async () => {
    shell.native = true
    network.resolve()
    const harness = await mount()
    try {
      await act(async () => { select('chatA') })
      shell.visibleChat = null
      vi.mocked(chatService.getMessages).mockClear()
      await act(async () => { shell.foreground.dispatchEvent(new Event('foreground')) })
      expect(chatService.getMessages).not.toHaveBeenCalled()
    } finally { harness.cleanup() }
  })

  it('releases native initial priority on a failed list read', async () => {
    shell.native = true
    projectionStub.hydrateImpl = async () => { throw new Error('list unavailable') }
    const harness = await mount()
    try {
      const scheduling = coordinatorFactory.mock.calls[0]?.[3] as import('../../../../apps/desktop/src/lib/accountRevisionRuntime').AccountRevisionScheduling
      await scheduling.beforeRequest(new AbortController().signal)
      expect(scheduling).toBeDefined()
    } finally { harness.cleanup() }
  })

  it('a decision event reads no list: no list-row field comes from decisions, and nothing claims it', async () => {
    const harness = await mount()
    try {
      await act(async () => { await Promise.resolve() })
      const reads = projectionStub.hydrateCalls
      expect(revisionListeners.get('gugu_decision_event')?.size ?? 0).toBe(0)
      for (const listener of revisionListeners.get('gugu_decision_event') ?? []) await listener([{ event: 'gugu_decision_event' }])
      expect(projectionStub.hydrateCalls).toBe(reads)
    } finally { harness.cleanup() }
  })

  it('does not add account scheduling on desktop', async () => {
    const desktop = await mount()
    try { expect(coordinatorFactory.mock.calls[0]?.[3]).toBeUndefined() } finally { desktop.cleanup() }
  })

  it('keeps a denied topic visible and removes it only after authoritative archival succeeds', async () => {
    network.resolve()
    projectionStub.rows = [{ ...chatA, kind: 'topic', source_chat_id: 'source' }, chatB]
    const harness = await mount()
    try {
      vi.mocked(topicService.archiveTopic).mockRejectedValueOnce(new Error('Only the topic creator can delete it'))
      await act(async () => {
        await expect(listActions.deleteChat('chatA', true)).rejects.toThrow('Only the topic creator')
      })
      expect(listActions.chats.map((row) => row.id)).toContain('chatA')
      expect(chatService.archiveChat).not.toHaveBeenCalled()
      await act(async () => { await listActions.deleteChat('chatA', true) })
      expect(topicService.archiveTopic).toHaveBeenLastCalledWith('chatA')
      expect(listActions.chats.map((row) => row.id)).not.toContain('chatA')
    } finally { harness.cleanup() }
  })

  it('keeps group deletion on the group archival route', async () => {
    network.resolve()
    projectionStub.rows = [{ ...chatA, kind: 'group' }, chatB]
    const harness = await mount()
    try {
      await act(async () => { await listActions.deleteChat('chatA', true) })
      expect(chatService.archiveChat).toHaveBeenCalledWith('chatA')
      expect(topicService.archiveTopic).not.toHaveBeenCalled()
      // The answer's list version is the row's tombstone now, as the `list archived` it stands for (@@@list-v).
      expect(projectionStub.applied).toEqual([{ kind: 'gone', chat_id: 'chatA', archived: true, seat: 'kept', list_v: '1' }])
    } finally { harness.cleanup() }
  })

  it('leaving a group applies its answer as the list event my seat left by, and an answer without a list version fails loudly', async () => {
    network.resolve()
    projectionStub.rows = [{ ...chatA, kind: 'group' }, chatB]
    const harness = await mount()
    try {
      await act(async () => { await listActions.leaveGroup('chatA') })
      expect(projectionStub.applied).toEqual([{ kind: 'gone', chat_id: 'chatA', archived: false, seat: 'gone', list_v: '2' }])
      projectionStub.applied = []
      vi.mocked(chatService.removeGroupMember).mockResolvedValueOnce(null)
      await act(async () => { await expect(listActions.leaveGroup('chatB')).rejects.toThrow('answered no list version') })
      expect(projectionStub.applied).toEqual([])
      expect(listActions.chats.map((row) => row.id)).toContain('chatB')
    } finally { harness.cleanup() }
  })

  it('an archive answered after the account is gone changes nothing of its list', async () => {
    network.resolve()
    projectionStub.rows = [{ ...chatA, kind: 'group' }, chatB]
    const harness = await mount()
    const answer = deferred<string>()
    vi.mocked(chatService.archiveChat).mockImplementationOnce(() => answer.promise)
    const archiving = listActions.deleteChat('chatA', true)
    await harness.cleanup()
    answer.resolve('1')
    await archiving
    expect(projectionStub.applied).toEqual([])
  })

  it('盘上有这条会话的窗:网络还没回,第一帧就画出盘上的内容', async () => {
    await seed([msgA1])
    const harness = await mount()
    await act(async () => { select('chatA') })
    const first = framesOf('chatA')[0]
    expect(first?.messages.map((row) => row.id)).toEqual(['msgA1'])
    expect(first?.loadingMessages).toBe(false)
    network.resolve()
    harness.cleanup()
  })

  it('uses the current account cache after the committed shell activates effects', async () => {
    await seed([msgA1])
    const harness = createReactHarness()
    const render = (active: boolean) => renderWithAppProviders(harness,
      createElement(ChatProvider, { active, children: [createElement(Probe, { key: 'probe' }), createElement(Selector, { key: 'selector' })] }), { auth: { id: 'user1' } })
    await render(false)
    await render(true)
    await vi.waitFor(() => expect(openImRepositoryMock).toHaveBeenCalled(), WAIT)
    await act(async () => { select('chatA') })
    expect(framesOf('chatA').at(-1)?.messages.map((row) => row.id)).toEqual(['msgA1'])
    expect(sharedAccess.read('chatA').messageWindow.messages.map((row) => row.id)).toEqual(['msgA1'])
    network.resolve()
    harness.cleanup()
  })

  it('finishes an invalidated first read so unread navigation reaches presentation confirmation', async () => {
    projectionStub.rows = [{ ...chatA, first_unread: { message_id: 'msgA1', seq: 1 }, calls: 1, first_call: null }, chatB]
    const harness = await mount(createElement(ScopedProbe, { chatId: 'chatA' }))
    const { UI_EVENTS } = await import('../../../../apps/desktop/src/lib/uiEvents')
    const confirm = vi.fn((event: Event) => {
      const detail = (event as CustomEvent).detail
      detail.confirm(detail.messageId)
    })
    window.addEventListener(UI_EVENTS.openUnreadMessage, confirm)
    let navigation: Promise<void> = Promise.resolve()
    try {
      await vi.waitFor(() => expect(chatService.getMessages).toHaveBeenCalled(), WAIT)
      await act(async () => { select('chatA') })
      await act(async () => { navigation = sharedAccess.actions('chatA').openUnreadChat('chatA') })
      expect(confirm).not.toHaveBeenCalled()
      await act(async () => { network.resolve() })
      await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce(), WAIT)
      await navigation
      expect(sharedAccess.read('chatA').loading).toBe(false)
    } finally { network.resolve(); window.removeEventListener(UI_EVENTS.openUnreadMessage, confirm); harness.cleanup() }
  })

  it('selects a badged chat even if a hidden explicit scope already owns its reader', async () => {
    network.resolve()
    projectionStub.rows = [{ ...chatA, first_unread: { message_id: 'msgA1', seq: 1 }, calls: 1, first_call: null }, chatB]
    const harness = await mount(createElement(ScopedProbe, { chatId: 'chatA' }))
    try {
      await vi.waitFor(() => expect(sharedAccess.read('chatA').loading).toBe(false), WAIT)
      await act(async () => { select('chatB') })
      await act(async () => { await sharedAccess.actions(null).openUnreadChat('chatA') })
      expect(frames.at(-1)?.activeChatId).toBe('chatA')
    } finally { harness.cleanup() }
  })

  it('sends from a full off-bottom viewport without cutting off its ACK or reloading the tail', async () => {
    network.resolve()
    projectionStub.rows = [{ ...chatA, kind: 'group' }, chatB]
    const ack = deferred<MessageItem>()
    vi.mocked(chatService.sendMessage).mockImplementation(() => ack.promise)
    const harness = await mount(createElement(ScopedProbe, { chatId: 'chatA' }))
    try {
      await vi.waitFor(() => expect(scopedLines.get('chatA')?.messages.length).toBe(1), WAIT)
      await act(async () => {
        // This suite replaces the account coordinator. Its line consumers now
        // receive arrivals only after the real account repository commit.
        for (let seq = 2; seq <= 121; seq++) {
          await arrive(message({ id: `send-${seq}`, chat_id: 'chatA', seq, sender_user_id: 'a1', content: 'incoming' }))
        }
      })
      // The last arrivals land a moment after they are delivered: leave the tail only once the window holds it. A fact,
      // not a clock (vitest.config.ts @@@no-case-budget): how long the write queue takes is the machine's load.
      const tail = Array.from({ length: 40 }, (_, index) => index + 82)
      await awaitFact('the window holds the tail', () => {
        const seqs = scopedLines.get('chatA')!.messageWindow.messages.map((row) => row.seq)
        return seqs.join() === tail.join() || undefined
      })
      await act(async () => { scopedLines.get('chatA')!.setFollowingTail(false) })
      const before = scopedLines.get('chatA')!.messageWindow
      // A window that followed the tail stays at the reset size; it is full at 40.
      expect(before.messages).toHaveLength(40)
      vi.mocked(chatService.getMessages).mockClear()
      await act(async () => { await scopedLines.get('chatA')!.sendMessage('full-window-send') })
      const pending = scopedLines.get('chatA')!.messageWindow.messages.find((row) => row.content === 'full-window-send')!
      expect(pending).toMatchObject({ seq: -1, local_send_state: 'sending' })
      expect(scopedLines.get('chatA')!.messageWindow).toMatchObject({ hasNewer: false, viewVersion: before.viewVersion,
        navigation: 'latest', navigationVersion: before.navigationVersion + 1 })
      await act(async () => { ack.resolve({ ...pending, seq: 122, local_send_state: undefined }) })
      await vi.waitFor(() => expect(scopedLines.get('chatA')!.messageWindow.messages.at(-1)).toMatchObject({ id: pending.id, seq: 122 }), WAIT)
      expect(scopedLines.get('chatA')!.messageWindow.viewVersion).toBe(before.viewVersion)
      expect(chatService.getMessages).not.toHaveBeenCalled()
    } finally { harness.cleanup() }
  })

  it('shows a topic attachment placeholder at the latest page and keeps it, failed and resendable, when its declaration fails', async () => {
    network.resolve()
    const all = Array.from({ length: 200 }, (_, index) => message({ id: `att-${index + 1}`, chat_id: 'chatA', seq: index + 1 }))
    vi.mocked(chatService.getMessages).mockImplementation(async (_chat, _user, way, limit = 40, before, after) =>
      way === 'loadOlder' ? all.filter((row) => row.seq < before!).slice(-limit)
        : way === 'loadNewer' ? all.filter((row) => row.seq > after!).slice(0, limit) : all.slice(-40))
    vi.mocked(chatService.getMessageById).mockImplementation(async (id) => all.find((row) => row.id === id) ?? null)
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:pending-topic')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const upload = deferred<string>()
    uploads.declare.mockImplementation(() => upload.promise)
    const harness = await mount(createElement(ScopedProbe, { chatId: 'chatA' }))
    let send: Promise<unknown> = Promise.resolve()
    try {
      await vi.waitFor(() => expect(scopedLines.get('chatA')!.messageWindow.messages.at(-1)?.seq).toBe(200), WAIT)
      await act(async () => { await scopedLines.get('chatA')!.loadMessageAnchor('att-20') })
      expect(scopedLines.get('chatA')!.messageWindow.hasNewer).toBe(true)
      await act(async () => { send = scopedLines.get('chatA')!.sendAttachments([new File(['body'], 'topic.txt')]) })
      await vi.waitFor(() => expect(scopedLines.get('chatA')!.messageWindow.messages.some((row) => row.seq < 0 && row.content_type === 'attachment')).toBe(true), WAIT)
      expect(scopedLines.get('chatA')!.messageWindow.hasNewer).toBe(false)
      // The file is a row once the send returns, before it is declared: the composer is free again.
      const rowId = await send
      expect(scopedLines.get('chatA')!.messageWindow.messages.find((row) => row.seq < 0)?.id).toBe(rowId)
      await act(async () => { upload.reject(new Error('declaration refused')) })
      await vi.waitFor(() => expect(scopedLines.get('chatA')!.messageWindow.messages.find((row) => row.id === rowId)).toMatchObject({ local_send_state: 'failed', local_send_retryable: true }), WAIT)
      expect(uploads.commit).not.toHaveBeenCalled()
    } finally { upload.resolve('unused'); harness.cleanup() }
  })

  it('builds the optimistic reply preview from the sending viewport history, outside the account tail', async () => {
    network.resolve()
    const all = Array.from({ length: 200 }, (_, index) => message({ id: `reply-${index + 1}`, chat_id: 'chatA', seq: index + 1, content: `old ${index + 1}` }))
    vi.mocked(chatService.getMessages).mockImplementation(async (_chat, _user, way, limit = 40, before, after) =>
      way === 'loadOlder' ? all.filter((row) => row.seq < before!).slice(-limit)
        : way === 'loadNewer' ? all.filter((row) => row.seq > after!).slice(0, limit) : all.slice(-40))
    vi.mocked(chatService.getMessageById).mockImplementation(async (id) => all.find((row) => row.id === id) ?? null)
    const ack = deferred<MessageItem>()
    vi.mocked(chatService.sendMessage).mockImplementation(() => ack.promise)
    const harness = await mount(createElement(ScopedProbe, { chatId: 'chatA' }))
    try {
      await vi.waitFor(() => expect(scopedLines.get('chatA')?.messages.at(-1)?.seq).toBe(200), WAIT)
      await act(async () => { await scopedLines.get('chatA')!.loadMessageAnchor('reply-20') })
      expect(sharedAccess.read('chatA').messageWindow.messages.some((row) => row.id === 'reply-20')).toBe(false)
      await act(async () => { await scopedLines.get('chatA')!.sendMessage('reply from history', { replyToMessageId: 'reply-20' }) })
      const pending = scopedLines.get('chatA')!.messages.find((row) => row.content === 'reply from history')!
      expect(pending).toMatchObject({ local_send_state: 'sending', reply_to_message_id: 'reply-20',
        reply_to_sender_user_id: all[19]!.sender_user_id, reply_to_content: 'old 20' })
      await act(async () => { ack.resolve({ ...pending, seq: 201, local_send_state: null }) })
    } finally { harness.cleanup() }
  })

  it('重选当前会话:视图版本不变(不整列表重挂)', async () => {
    await seed([msgA1])
    const harness = await mount()
    await act(async () => { select('chatA') })
    const version = frames.at(-1)?.messageWindow?.viewVersion
    expect(version).toBeTypeOf('number')
    await act(async () => { select('chatA') })
    expect(frames.at(-1)?.messageWindow?.viewVersion).toBe(version)
    network.resolve()
    harness.cleanup()
  })
  it('two panes and the primary selection share one reader and one revision owner for the same chat', async () => {
    const harness = await mount(createElement('div', null,
      createElement(ScopedProbe, { chatId: 'chatA' }), createElement(ScopedProbe, { chatId: 'chatA' })))
    await act(async () => { select('chatA') })
    await vi.waitFor(() => expect(chatService.getMessages).toHaveBeenCalledWith('chatA', 'user1', 'initialLoad', expect.any(Number)), WAIT)
    expect(vi.mocked(chatService.getMessages).mock.calls.filter(([id]) => id === 'chatA')).toHaveLength(1)
    // One conversation consumer, independent of pane count: one listener on the conversation's channel.
    expect(channelListeners.get('chat:chatA|message')?.size).toBe(1)
    await act(async () => { network.resolve() })
    await vi.waitFor(() => expect(frames.at(-1)?.messages.map((row) => row.id)).toContain('msgA1'), WAIT)
    expect(frames.at(-1)?.messageWindow).not.toBe(scopedLines.get('chatA')!.messageWindow)
    expect(frames.at(-1)?.messages).toEqual(scopedLines.get('chatA')!.messages)
    expect(scopedLines.get('chatA')!.messages.map((row) => row.id)).toEqual(['msgA1'])
    harness.cleanup()
  })

  it('a topic paints the durable window on its first committed frame without selecting the primary chat', async () => {
    await seed([msgA1])
    const harness = await mount()
    await renderWithAppProviders(harness, createElement(ChatProvider, null, createElement(Probe), createElement(ScopedProbe, { chatId: 'chatA' })), { auth: { id: 'user1' } })
    expect(scopedFrames[0]?.ids).toEqual(['msgA1'])
    expect(frames.every((frame) => frame.activeChatId === null)).toBe(true)
    network.resolve()
    harness.cleanup()
  })

  it('two scopes share publication and reopen from memory with the network pending', async () => {
    network.resolve()
    const harness = await mount(createElement('div', null, createElement(ScopedProbe, { chatId: 'chatA' }), createElement(ScopedProbe, { chatId: 'chatB' })))
    await vi.waitFor(() => {
      expect(scopedFrames.some((frame) => frame.chatId === 'chatA' && frame.ids.includes('msgA1'))).toBe(true)
      expect(scopedFrames.some((frame) => frame.chatId === 'chatB' && frame.ids.includes('msgB1'))).toBe(true)
    }, WAIT)
    await renderWithAppProviders(harness, createElement(ChatProvider, null, createElement(Probe)), { auth: { id: 'user1' } })
    network = deferred<void>()
    vi.mocked(chatService.getMessages).mockClear().mockImplementation(async (id) => { await network.promise; return messagesByChat[id] ?? [] })
    scopedFrames.length = 0
    await renderWithAppProviders(harness, createElement(ChatProvider, null, createElement(Probe), createElement(ScopedProbe, { chatId: 'chatA' })), { auth: { id: 'user1' } })
    expect(scopedFrames[0]?.ids).toEqual(['msgA1'])
    expect(scopedFrames.every((frame) => frame.chatId === 'chatA' && !frame.ids.includes('msgB1'))).toBe(true)
    network.resolve()
    harness.cleanup()
  })

  it('a conversation reads the people its messages name who sit in no room of mine: once while it is open, a page further back and a thread only the new ones, again when it is opened again', async () => {
    network.resolve()
    let name = 'Old name'
    readPeople.mockReset().mockImplementation(async (ids) => ids.map((id) => displayIdentity(id, { display_name: name })))
    const said = (seq: number, sender_user_id: string) => message({ id: `said-${seq}`, chat_id: 'chatA', seq, sender_user_id, content: 'hi' })
    const tail = Array.from({ length: 30 }, (_, index) => said(index + 31, 'left'))
    vi.mocked(chatService.getMessages).mockImplementation(async (_id, _user, _source, _limit, before) => before ? [said(29, 'left'), said(30, 'left-before')] : tail)
    vi.mocked(chatService.getThreadMessages).mockResolvedValue([said(61, 'left'), said(62, 'left-in-thread')])
    const asked = () => readPeople.mock.calls.map(([ids]) => [...ids].sort())
    const shown = () => repository.snapshot().identity.find((row) => row.id === 'left')?.value.display_name
    const pane = (harness: Awaited<ReturnType<typeof mount>>, open: boolean) => renderWithAppProviders(harness,
      createElement(ChatProvider, null, createElement(Probe), createElement(Selector), open ? createElement(ScopedProbe, { chatId: 'chatA' }) : null), { auth: { id: 'user1' } })
    const harness = await mount()
    try {
      await pane(harness, true)
      await vi.waitFor(() => expect(shown()).toBe('Old name'), WAIT)
      await act(async () => { await scopedLines.get('chatA')!.refreshMessages() })
      expect(asked()).toEqual([['left']])
      await act(async () => { await scopedLines.get('chatA')!.loadOlderMessages() })
      await vi.waitFor(() => expect(asked()).toEqual([['left'], ['left-before']]), WAIT)
      await act(async () => { scopedLines.get('chatA')!.openThread('said-31') })
      await vi.waitFor(() => expect(asked()).toEqual([['left'], ['left-before'], ['left-in-thread']]), WAIT)
      name = 'New name'
      await pane(harness, false)
      await pane(harness, true)
      await vi.waitFor(() => expect(shown()).toBe('New name'), WAIT)
      expect(asked()[3]).toContain('left')
      expect(asked()).toHaveLength(4)
    } finally {
      vi.mocked(chatService.getThreadMessages).mockResolvedValue([])
      readPeople.mockReset().mockResolvedValue([])
      await harness.cleanup()
    }
  })

  it('does not attach the previous chat’s watermarks to bodies painted before the new watermarks arrive', async () => {
    network.resolve()
    const watermarks = deferred<Record<string, number>>()
    vi.mocked(chatService.getOtherMembersReadSeqs).mockImplementation((chatId) => chatId === 'chatA' ? Promise.resolve({ a1: 99 }) : watermarks.promise)
    const harness = await mount()
    try {
      await act(async () => { select('chatA') })
      await vi.waitFor(() => expect(framesOf('chatA').at(-1)?.memberReadSeqs).toEqual({ a1: 99 }), WAIT)
      await act(async () => { select('chatB') })
      await vi.waitFor(() => expect(framesOf('chatB').at(-1)?.messages.map((row) => row.id)).toEqual(['msgB1']), WAIT)
      expect(framesOf('chatB').at(-1)?.memberReadSeqs).toEqual({})
      // The network gate releases the reads, but the chat line still has to publish them.
      await act(async () => {
        watermarks.resolve({ b1: 1 })
        await conversationOpened('user1', 'chatB')
      })
      expect(framesOf('chatB').at(-1)?.memberReadSeqs).toEqual({ b1: 1 })
    } finally {
      watermarks.resolve({ b1: 1 })
      harness.cleanup()
    }
  })

  it('retains a peer arrival while a secondary cold page is pending', async () => {
    const harness = await mount(createElement(ScopedProbe, { chatId: 'chatA' }))
    try {
      await vi.waitFor(() => expect(channelListeners.get('chat:chatA|message')?.size).toBe(1), WAIT)
      expect(scopedLines.get('chatA')?.messageWindowReady).toBe(false)
      // An event that comes while the open is still on the network waits for its answer, then lands after it.
      await act(async () => { await arrive(message({ id: 'live-2', chat_id: 'chatA', seq: 2, sender_user_id: 'peer', content: 'arrival' })) })
      await act(async () => { network.resolve() })
      await vi.waitFor(() => expect(sharedAccess.read('chatA').messageWindow.messages.map((row) => row.id)).toEqual(['msgA1', 'live-2']), WAIT)
      await vi.waitFor(() => expect(scopedLines.get('chatA')?.messageWindowReady).toBe(true), WAIT)
    } finally { network.resolve(); harness.cleanup() }
  })

  it('bounds a visible secondary stream to the tail window and keeps it on a fresh snapshot', async () => {
    network.resolve()
    const harness = await mount(createElement(ScopedProbe, { chatId: 'chatA' }))
    try {
      await vi.waitFor(() => expect(scopedFrames.some((frame) => frame.ids.includes('msgA1'))).toBe(true), WAIT)
      const emit = async (seq: number) => {
        await arrive(message({ id: `stream-${seq}`, chat_id: 'chatA', seq, sender_user_id: 'a1', content: 'stream' }))
      }
      await act(async () => { for (let seq = 2; seq <= 201; seq++) await emit(seq) })
      // The window stays at the tail size; the store keeps the newest 120 of the stream (the phone's retention).
      const expected = Array.from({ length: 40 }, (_, index) => index + 162)
      const stored = Array.from({ length: 120 }, (_, index) => index + 82)
      // Each arrival lands through the store's write queue, so the last ones show a moment after they arrive.
      await vi.waitFor(() => expect(sharedAccess.read('chatA').messageWindow.messages.map((row) => row.seq)).toEqual(expected), WAIT)
      await vi.waitFor(async () => expect(await storedSeqs('chatA')).toEqual(stored), WAIT)
      messagesByChat.chatA = Array.from({ length: 40 }, (_, index) => message({ id: `stream-${index + 162}`, chat_id: 'chatA', seq: index + 162 }))
      await act(async () => { await sharedAccess.actions('chatA').refreshMessages() })
      expect(sharedAccess.read('chatA').messageWindow.messages.map((row) => row.seq)).toEqual(expected)
      expect(scopedFrames.at(-1)?.ids).toHaveLength(40)
      // A fresh snapshot replaces the view's window, never the stored history behind it.
      await renderWithAppProviders(harness, createElement(ChatProvider, null, createElement(Probe)), { auth: { id: 'user1' } })
      expect(await storedSeqs('chatA')).toEqual(stored)
    } finally { harness.cleanup() }
  })

})

describe('第一次打开聊天时问通知权限', () => {
  beforeEach(async () => {
    clearMessageWindows('user1')
    initializeMessageWindows('user1')
    localStorage.clear()
    network = deferred<void>()
    network.resolve()
    shell.notificationState = 'prompt'
    shell.askNotifications.mockClear()
    projectionStub.reset()
    projectionStub.rows = [chatA, chatB]
    const actual = await vi.importActual<typeof import('../../../../apps/desktop/src/lib/imRepository')>('../../../../apps/desktop/src/lib/imRepository')
    repository = await actual.openImRepository('user1', { adapter: createMemoryLocalSyncDb() })
    openImRepositoryMock.mockReset()
    openImRepositoryMock.mockResolvedValue(repository)
  })

  it('opening a DM asks the system, and not at startup', async () => {
    const harness = await mount()
    try {
      expect(shell.askNotifications).not.toHaveBeenCalled()
      await act(async () => { select('chatA') })
      await vi.waitFor(() => expect(shell.askNotifications).toHaveBeenCalledExactlyOnceWith('notifications'), WAIT)
    } finally { await harness.cleanup() }
  })

  it('does not ask again on this device, also after the app starts again', async () => {
    let harness = await mount()
    try {
      await act(async () => { select('chatA') })
      await vi.waitFor(() => expect(shell.askNotifications).toHaveBeenCalledTimes(1), WAIT)
      await act(async () => { select('chatB') })
      await act(async () => { select(null) })
      await act(async () => { select('chatA') })
    } finally { await harness.cleanup() }
    // The person dismissed it; Android still reports it as askable after a first refusal.
    harness = await mount()
    try {
      await act(async () => { select('chatB') })
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
      expect(shell.askNotifications).toHaveBeenCalledTimes(1)
    } finally { await harness.cleanup() }
  })
})
