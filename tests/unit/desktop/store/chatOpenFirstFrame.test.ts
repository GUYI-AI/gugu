// @vitest-environment jsdom
// 打开一条会话的第一帧:盘上有这条会话的窗时,选中后**第一次提交**就带着它(不先挂骨架、再卸骨架挂列表);
// 重选当前会话不换视图版本(视图版本是消息列表的 key,一换整个列表重挂、滚动位置重置)。
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { forgetArchivedGroups, readArchivedGroups } from '../../../../apps/desktop/src/lib/archivedGroupsRead'
import { act, createElement, useLayoutEffect, useState } from 'react'
import { chat, deferred, displayIdentity, message, createReactHarness, renderWithAppProviders, WAIT } from '../../../support/testHarness'
import { awaitFact } from '../../../support/awaitFact'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { ChatContextValue } from '../../../../apps/desktop/src/store/chatContext'
import { freshLink } from '../../../support/freshLink'
import { link } from '../../../../apps/desktop/src/lib/connection/link'
const msgA1: MessageItem = message({ id: 'msgA1', chat_id: 'chatA', sender_user_id: 'a1', content: 'hello from A' })
const msgB1: MessageItem = message({ id: 'msgB1', chat_id: 'chatB', sender_user_id: 'b1', content: 'hello from B' })
const chatA = chat({ id: 'chatA', kind: 'dm', name: 'Agent A' })
const chatB = chat({ id: 'chatB', kind: 'dm', name: 'Agent B' })
let network = deferred<void>()
let messagesByChat: Record<string, MessageItem[]> = { chatA: [msgA1], chatB: [msgB1] }
const { openImRepositoryMock, shell, channelListeners, standing, readSeqs, rosterV, joinSeqs } = vi.hoisted(() => ({
  /** How far each other member has read, in the answer of open_chat. */
  readSeqs: vi.fn(async (_chatId: string): Promise<Record<string, number>> => ({})),
  /** The roster version an open_chat asked now answers at, and where its members joined. */
  rosterV: { current: 0 },
  joinSeqs: vi.fn((_chatId: string): Record<string, number> => ({})),
  /** The realtime topics' listeners, `topic|event` → each subscription's listener. */
  channelListeners: new Map<string, Set<(payload: unknown, event: string) => void>>(),
  standing: new Set<string>(),
  shell: { native: false, channelReady: true, visibleChat: null as string | null, foreground: new EventTarget(),
    notificationState: 'granted' as 'granted' | 'prompt', askNotifications: vi.fn(async () => 'granted' as const) },
  openImRepositoryMock: vi.fn(),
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
import { createAccountListStub } from '../../../support/accountListStub'
// The list is the account's (@@@account-list); these cases are about the conversation opened from it.
const list = createAccountListStub()
vi.mock('../../../../apps/desktop/src/lib/sync/accountList', () => ({ createAccountList: (at: Parameters<typeof list.create>[0]) => list.create(at) }))
vi.mock('../../../../apps/desktop/src/lib/chat', () => ({
  chatService: {
    getMessages: vi.fn(async (chatId: string) => { await network.promise; return messagesByChat[chatId] ?? [] }),
    getThreadMessages: vi.fn(async () => []),
    markRead: vi.fn(async () => {}),
    sendMessage: vi.fn(async () => {}),
    getMessageById: vi.fn(async () => null),
    fetchMessageOverlays: vi.fn(async () => new Map()),
    archiveChat: vi.fn(async () => '1'),
    deleteMessage: vi.fn(async () => {}),
    toggleReaction: vi.fn(async () => {}),
    createGroupChat: vi.fn(async () => { throw new Error('noop') }),
    _callCountsBySource: {} as Record<string, number>,
  },
}))
vi.mock('../../../../apps/desktop/src/lib/topics', () => ({ topicService: { archiveTopic: vi.fn(async () => '1'), listTopicsOfChat: vi.fn(async () => []) } }))
// open_chat stands on the same network gate and the same rows as the page reads: it answers the conversation's rows
// (the stored tail through the latest one) and lands them in the store as the real reader does.
vi.mock('../../../../apps/desktop/src/lib/conversationReads', async () => {
  const { chatService } = await import('../../../../apps/desktop/src/lib/chat')
  const { ingestMessages } = await import('../../../../apps/desktop/src/lib/messageIngest')
  return {
    conversationEventsSince: vi.fn(async () => ({ events: [], truncated: false })),
    refreshStoredRange: vi.fn(async () => {}),
    openConversation: vi.fn(async (viewerId: string, chatId: string) => {
      const roster = rosterV.current
      const rows = await chatService.getMessages(chatId, viewerId, 'initialLoad', 30)
      const latest = Math.max(0, ...rows.map(row => row.seq))
      await ingestMessages(viewerId, { writes: rows.map(message => ({ type: 'put' as const, message })),
        // As the real answer: a full page reaches back to its oldest row, a short one to the start.
        ranges: latest ? [{ chatId, threadRootId: null, fromSeq: rows.length < 30 ? 1 : Math.min(...rows.map(row => row.seq)), toSeq: latest, ev: latest }] : [] })
      return { ev: latest, latestSeq: latest, viewV: 0, room: { roster, settings: 0, tasks: 0, announcements: 0 },
        reads: await readSeqs(chatId), joins: joinSeqs(chatId) }
    }),
  }
})
vi.mock('../../../../apps/desktop/src/lib/connection', () => ({
  listenAccount: vi.fn(() => () => {}),
  listenTo: vi.fn(() => () => {}),
  stands: (topic: string) => standing.has(topic),
  onSettled: () => () => {},
  // The server answers every join at once.
  listen: (topic: string, eventName: string, onEvent: (payload: unknown, event: string) => void, onState?: (state: 'stood' | 'fell') => void) => {
    const key = `${topic}|${eventName}`
    if (!channelListeners.has(key)) channelListeners.set(key, new Set())
    channelListeners.get(key)!.add(onEvent)
    if (shell.channelReady) { standing.add(topic); queueMicrotask(() => onState?.('stood')) }
    return () => { channelListeners.get(key)?.delete(onEvent) }
  },
}))
vi.mock('../../../../apps/desktop/src/lib/imRepository', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../apps/desktop/src/lib/imRepository')>()
  return { ...actual, openImRepository: openImRepositoryMock }
})
// 消息窗落盘会顺带补发送者身份;这里不连网。
vi.mock('../../../../apps/desktop/src/lib/identityReadAdapter', () => ({ readDisplayIdentities: async () => [] }))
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
const { conversationOpened, isConversationCurrent } = await import('../../../../apps/desktop/src/lib/conversationChannel')
const { chatService } = await import('../../../../apps/desktop/src/lib/chat')
const { openConversation, conversationEventsSince } = await import('../../../../apps/desktop/src/lib/conversationReads')
const { topicService } = await import('../../../../apps/desktop/src/lib/topics')
const { createMemoryLocalSyncDb } = await import('../../../../apps/desktop/src/lib/localSyncDb')
const { ingestMessages, readMessagePage } = await import('../../../../apps/desktop/src/lib/messageIngest')
// Seeds go through the message store's own entry.
const seed = (rows: MessageItem[]) => ingestMessages('user1', { writes: rows.map(message => ({ type: 'put' as const, message })) })
/**
 * A new message on its conversation's channel, numbered by its seq (the mocked open answers ev = the latest seq).
 * It is delivered, not landed: the row reaches the store through its write queue, whose IndexedDB steps run on
 * setImmediate, so a test that reads the landed state waits for it.
 */
const arrive = async (item: MessageItem) => {
  const row = { reactions: [], deliveries: [], delivery_blocks: [], deleted_at: null, ...item, ev: item.seq }
  for (const listener of channelListeners.get(`chat:${item.chat_id}|*`) ?? []) listener({ ev: item.seq, row }, 'message')
  await new Promise(resolve => setTimeout(resolve, 0))
}
const { clearMessageWindows, initializeMessageWindows } = await import('../../../../apps/desktop/src/lib/messageWindows')
const storedSeqs = async (chatId: string) => (await readMessagePage('user1', { chatId, limit: 500 })).rows.map(row => row.seq)

type Frame = Pick<ChatContextValue, 'activeChatId' | 'messages' | 'loadingMessages' | 'messageWindow' | 'memberReadSeqs' | 'memberJoinSeqs'>
const frames: Frame[] = []
let sharedAccess: ChatContextValue['conversations']
function Probe() {
  sharedAccess = useChatStore('conversations').conversations
  const { activeChatId, messages, loadingMessages, messageWindow, memberReadSeqs, memberJoinSeqs } = useChatStore('activeChatId', 'messages', 'loadingMessages', 'messageWindow', 'memberReadSeqs', 'memberJoinSeqs')
  // 记**提交了的**帧(layout 阶段),不是渲染尝试:提交了的才会被画出来。
  useLayoutEffect(() => { frames.push({ activeChatId, messages, loadingMessages, messageWindow, memberReadSeqs, memberJoinSeqs }) })
  return null
}
let select: (id: string | null) => void = () => { throw new Error('store not mounted') }
let listActions: Pick<ChatContextValue, 'chats' | 'deleteChat'>
let followCurrent: ChatContextValue['setFollowingTail']
function Selector() {
  select = useChatStore('setActiveChatId').setActiveChatId
  listActions = useChatStore('chats', 'deleteChat')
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
    freshLink()
    // Each case starts on a fresh IndexedDB (tests/support/setup); the in-memory windows over it start fresh too.
    clearMessageWindows('user1')
    initializeMessageWindows('user1')
    shell.native = false
    shell.channelReady = true
    vi.mocked(openConversation).mockClear()
    shell.visibleChat = null
    shell.foreground = new EventTarget()
    vi.mocked(topicService.archiveTopic).mockReset().mockResolvedValue('1')
    vi.mocked(chatService.archiveChat).mockClear()
    network = deferred<void>()
    vi.mocked(chatService.getMessages).mockClear().mockImplementation(async (id) => { await network.promise; return messagesByChat[id] ?? [] })
    vi.mocked(chatService.getMessageById).mockResolvedValue(null)
    scopedFrames.length = 0
    scopedLines.clear()
    messagesByChat = { chatA: [msgA1], chatB: [msgB1] }
    rosterV.current = 0
    joinSeqs.mockReset().mockReturnValue({})
    standing.clear()
    list.reset()
    list.rows = [chatA, chatB]
    const actual = await vi.importActual<typeof import('../../../../apps/desktop/src/lib/imRepository')>('../../../../apps/desktop/src/lib/imRepository')
    repository = await actual.openImRepository('user1', { adapter: createMemoryLocalSyncDb() })
    openImRepositoryMock.mockReset()
    openImRepositoryMock.mockResolvedValue(repository)
  })

  it('keeps the new contact DM title and composer when the first list refresh has not projected it yet', async () => {
    const { PersonContactProfileCard } = await import('@/components/contacts/ContactProfileCard')
    const { ChatAreaPanel } = await import('@/components/ChatAreaPanel')
    const { createOptimisticDmChat } = await import('@gugu/core/shared/ui/chatModels')
    const person = displayIdentity('friend-no-chat', { display_name: 'First chat with Pat', type: 'human' })
    await repository.putIdentities([person])
    const dm = 'unprojected-dm'
    const openDm = vi.fn(async () => dm)
    network.resolve()
    function FromContact() {
      const { upsertChat, refreshChats } = useChatStore('upsertChat', 'refreshChats')
      const [open, setOpen] = useState<string | null>(null)
      if (open) return createElement(ChatAreaPanel, { chatId: open })
      return createElement(PersonContactProfileCard, { contact: person, onSwitchToChat: async () => {
        const id = await openDm()
        upsertChat(createOptimisticDmChat(id, person.id))
        setOpen(id)
        await refreshChats()
      } })
    }
    const harness = await mount(createElement(FromContact))
    try {
      expect(listActions.chats.map(row => row.id)).not.toContain(dm)
      const button = harness.container.querySelector<HTMLButtonElement>('[data-testid="contacts-detail-send-message-button"]')!
      expect(button).not.toBeNull()
      await act(async () => { button.click() })
      expect(openDm).toHaveBeenCalledTimes(1)
      expect(harness.container.textContent).toContain(person.display_name)
      expect(harness.container.querySelector('[contenteditable="true"]')).not.toBeNull()
    } finally { harness.cleanup() }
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
      // Read when it is opened, without waiting for its channel (SPEC §2.2).
      await vi.waitFor(() => expect(openConversation).toHaveBeenCalledTimes(1), WAIT)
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
    readSeqs.mockReturnValueOnce(firstReads.promise)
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

  it('the link back on a phone catches up the open conversation once, keeping its window; a push or a return with the link up does not', async () => {
    shell.native = true
    network.resolve()
    const harness = await mount()
    const recover = () => { link.os(false); link.os(true) }
    try {
      await act(async () => { select('chatA') })
      shell.visibleChat = 'chatA'
      act(() => followCurrent(true))
      await vi.waitFor(() => expect(framesOf('chatA').at(-1)?.messages.map(row => row.id)).toEqual(['msgA1']), WAIT)
      await act(async () => { await conversationOpened('user1', 'chatA') })
      vi.mocked(chatService.getMessages).mockClear()
      vi.mocked(conversationEventsSince).mockClear()
      await act(async () => {
        window.dispatchEvent(new Event('gugu:ios-push-reconcile'))
        shell.foreground.dispatchEvent(new Event('foreground'))
      })
      expect(conversationEventsSince).not.toHaveBeenCalled()
      await act(async () => { recover() })
      // The conversation catches up from its event number and keeps the current message window.
      expect(conversationEventsSince).toHaveBeenCalledTimes(1)
      expect(chatService.getMessages).not.toHaveBeenCalled()
      expect(framesOf('chatA').at(-1)?.messages.map(row => row.id)).toEqual(['msgA1'])
    } finally { await harness.cleanup() }
    recover()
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
      await act(async () => { link.os(false); link.os(true) })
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
      await act(async () => { link.os(false); link.os(true) })
      expect(chatService.getMessages).not.toHaveBeenCalled()
    } finally { harness.cleanup() }
  })

  it.each([['a phone', true], ['a desktop', false]])('on %s a list that cannot be read holds up no conversation', async (_name, native) => {
    shell.native = native
    list.fails = true
    network.resolve()
    const harness = await mount()
    try {
      await act(async () => { select('chatA') })
      await vi.waitFor(() => expect(framesOf('chatA').at(-1)?.messages.map(row => row.id)).toEqual(['msgA1']), WAIT)
    } finally { harness.cleanup() }
  })

  it('keeps a denied topic visible and removes it only after authoritative archival succeeds', async () => {
    network.resolve()
    list.rows = [{ ...chatA, kind: 'topic', source_chat_id: 'source' }, chatB]
    const harness = await mount()
    try {
      vi.mocked(topicService.archiveTopic).mockRejectedValueOnce(new Error('Only the topic creator can delete it'))
      await act(async () => {
        await expect(listActions.deleteChat('chatA')).rejects.toThrow('Only the topic creator')
      })
      expect(listActions.chats.map((row) => row.id)).toContain('chatA')
      expect(chatService.archiveChat).not.toHaveBeenCalled()
      await act(async () => { await listActions.deleteChat('chatA') })
      expect(topicService.archiveTopic).toHaveBeenLastCalledWith('chatA')
      expect(list.left).toEqual([{ id: 'chatA', reason: 'archived', list_v: '1' }])
      expect(readArchivedGroups().has('chatA')).toBe(false)
      expect(listActions.chats.map((row) => row.id)).not.toContain('chatA')
    } finally { harness.cleanup() }
  })

  it('a conversation that leaves my list closes itself, not the one opened since', async () => {
    network.resolve()
    const harness = await mount()
    try {
      await act(async () => { select('chatA') })
      await act(async () => { select('chatB'); list.removed('chatA') })
      expect(frames.at(-1)?.activeChatId).toBe('chatB')
      await act(async () => { list.removed('chatB') })
      expect(frames.at(-1)?.activeChatId).toBeNull()
    } finally { harness.cleanup() }
  })

  // From the merge review (Q871), as written: an archive answer that comes after this account's provider went away writes
  // nothing for whoever comes next.
  it('Q871 a successful archive answer after disposal does not write the next account',async()=>{
    network.resolve();forgetArchivedGroups()
    list.rows=[{...chatA,kind:'group'},chatB]
    const harness=await mount()
    const ack=deferred<string>(),sent=deferred<void>()
    vi.mocked(chatService.archiveChat).mockImplementationOnce(async()=>{sent.resolve();return ack.promise})
    const p=listActions.deleteChat('chatA')
    await sent.promise
    harness.cleanup()
    forgetArchivedGroups()
    try { ack.resolve('1'); await p;expect(readArchivedGroups().has('chatA')).toBe(false) }
    finally{forgetArchivedGroups()}
  })

  it('keeps group deletion on the group archival route', async () => {
    network.resolve()
    list.rows = [{ ...chatA, kind: 'group' }, chatB]
    const harness = await mount()
    try {
      vi.mocked(chatService.archiveChat).mockRejectedValueOnce(new Error('denied'))
      await act(async () => { await expect(listActions.deleteChat('chatA')).rejects.toThrow('denied') })
      expect(readArchivedGroups().has('chatA')).toBe(false)
      await act(async () => { await listActions.deleteChat('chatA') })
      expect(chatService.archiveChat).toHaveBeenCalledWith('chatA')
      expect(topicService.archiveTopic).not.toHaveBeenCalled()
      expect(readArchivedGroups().has('chatA')).toBe(true)
    } finally { harness.cleanup(); forgetArchivedGroups() }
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
    list.rows = [{ ...chatA, first_unread: { message_id: 'msgA1', seq: 1 }, calls: 1, first_call: null }, chatB]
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
    list.rows = [{ ...chatA, first_unread: { message_id: 'msgA1', seq: 1 }, calls: 1, first_call: null }, chatB]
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
    list.rows = [{ ...chatA, kind: 'group' }, chatB]
    const ack = deferred<MessageItem>()
    vi.mocked(chatService.sendMessage).mockImplementation(() => ack.promise)
    const harness = await mount(createElement(ScopedProbe, { chatId: 'chatA' }))
    try {
      await vi.waitFor(() => expect(scopedLines.get('chatA')?.messages.length).toBe(1), WAIT)
      await act(async () => {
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
  it('two panes and the primary selection share one reader and one channel listener for the same chat', async () => {
    const harness = await mount(createElement('div', null,
      createElement(ScopedProbe, { chatId: 'chatA' }), createElement(ScopedProbe, { chatId: 'chatA' })))
    await act(async () => { select('chatA') })
    await vi.waitFor(() => expect(chatService.getMessages).toHaveBeenCalledWith('chatA', 'user1', 'initialLoad', expect.any(Number)), WAIT)
    expect(vi.mocked(chatService.getMessages).mock.calls.filter(([id]) => id === 'chatA')).toHaveLength(1)
    // One conversation consumer, independent of pane count: one listener on the conversation's channel.
    expect(channelListeners.get('chat:chatA|*')?.size).toBe(1)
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

  it.each<{ reads: Record<string, number>; expected: Record<string, number> }>([
    { reads: { a1: 5, live: 6 }, expected: { a1: 5, live: 8 } },
    { reads: { a1: 1 }, expected: { a1: 1 } },
    { reads: {}, expected: {} },
  ])('paints warm group reads only for display before the next answer $reads', async ({ reads, expected }) => {
    const chatId = 'warm-group-reads'
    list.rows = [{ ...chatA, id: chatId, kind: 'group' }]
    messagesByChat = { [chatId]: [{ ...msgA1, chat_id: chatId }] }
    network.resolve()
    const answer = deferred<Record<string, number>>()
    const known = { a1: 3, left: 1 }
    // A previous window may still finish a read after unmount. Its reply must not consume this window's fixture.
    let opened = false
    readSeqs.mockReset().mockImplementation(async id => {
      if (id !== chatId) return {}
      if (opened) return answer.promise
      opened = true
      return known
    })
    const harness = await mount()
    try {
      await act(async () => { select(chatId) })
      // The listener proves the open is attached; otherwise conversationOpened resolves immediately.
      expect(channelListeners.get(`chat:${chatId}|*`)?.size).toBe(1)
      await act(async () => { await conversationOpened('user1', chatId) })
      expect(framesOf(chatId).at(-1)?.memberReadSeqs).toEqual(known)
      await act(async () => { select(null) })
      frames.length = 0
      await act(async () => { select(chatId) })
      const first = framesOf(chatId)[0]!
      expect(first.messages.map(row => row.id)).toEqual(['msgA1'])
      expect(first.memberReadSeqs).toEqual(known)
      expect(sharedAccess.read(chatId).memberReadSeqs).toEqual({})
      await act(async () => {
        if ('live' in reads) {
          for (const receive of channelListeners.get(`chat:${chatId}|*`)!) receive({ user_id: 'live', last_read_seq: 8 }, 'read')
        }
        answer.resolve(reads)
        await conversationOpened('user1', chatId)
      })
      expect(framesOf(chatId).at(-1)?.memberReadSeqs).toEqual(expected)
      expect(openConversation).toHaveBeenCalledTimes(2)
    } finally { answer.resolve({}); harness.cleanup(); readSeqs.mockReset() }
  })

  it.each([true, false])('never paints an early read as a complete group, even on the next opening (listed: %s)', async listed => {
    const { deriveReadReceipt, deriveMessageSendState } = await import('@gugu/core/shared/ui/messageState')
    const id = 'stable-roster'
    list.rows = listed ? [{ ...chatA, id, kind: 'group' }] : []
    messagesByChat = { [id]: [message({ id: 'mine2', chat_id: id, seq: 2, sender_user_id: 'user1', is_mine: true, content: 'two', to_user_ids: [] })] }
    network.resolve()
    const second = deferred<Record<string, number>>(), third = deferred<Record<string, number>>()
    let n = 0
    readSeqs.mockReset().mockImplementation(async chatId => {
      if (chatId !== id) return {}
      if (++n === 1) return { a: 3, b: 1, c: 1 }
      return n === 2 ? second.promise : third.promise
    })
    const harness = await mount()
    const state = (frame: Frame) => {
      const mine = frame.messages.find(row => row.id === 'mine2')!
      const facts = { agentIds: new Set<string>(), wakes: new Map() }
      return { receipt: deriveReadReceipt(mine, frame.memberReadSeqs, facts), sent: deriveMessageSendState(mine, frame.memberReadSeqs, facts) }
    }
    const read = (member: string, seq: number) => act(async () => {
      for (const receive of channelListeners.get('chat:' + id + '|*')!) receive({ user_id: member, last_read_seq: seq }, 'read')
    })
    try {
      await act(async () => { select(id) })
      await act(async () => { await conversationOpened('user1', id) })
      expect(state(framesOf(id).at(-1)!).receipt).toMatchObject({ readCount: 1, totalRecipients: 3 })
      await act(async () => { select(null) })
      frames.length = 0
      await act(async () => { select(id) })
      await vi.waitFor(() => expect(n).toBe(2), WAIT)
      expect(state(framesOf(id)[0]!).receipt).toMatchObject(listed ? { readCount: 1, totalRecipients: 3 } : { totalRecipients: 0 })
      await read('b', 4)
      // Held until this opening answers who the members are (@@@roster-delta): the painted seed stands meanwhile.
      expect(sharedAccess.read(id).memberReadSeqs).toEqual({})
      const partial = state(framesOf(id).at(-1)!)
      expect(partial.receipt).toMatchObject(listed ? { readCount: 1, totalRecipients: 3 } : { totalRecipients: 0 })
      await act(async () => { select(null) })
      await act(async () => { second.resolve({ a: 3, b: 2, c: 1 }); await second.promise })
      frames.length = 0
      await act(async () => { select(id) })
      const first = state(framesOf(id)[0]!)
      expect(first.receipt).toMatchObject(listed ? { readCount: 1, totalRecipients: 3 } : { totalRecipients: 0 })
      expect(sharedAccess.read(id).memberReadSeqs).toEqual({})
      await act(async () => { third.resolve({ a: 3, b: 4, c: 1 }); await conversationOpened('user1', id) })
      expect(n).toBe(3)
      expect(state(framesOf(id).at(-1)!).receipt).toMatchObject({ readCount: 2, totalRecipients: 3 })
      await read('c', 3)
      expect(state(framesOf(id).at(-1)!)).toMatchObject({ receipt: { readCount: 3, totalRecipients: 3 }, sent: 'read' })
      for (const frame of [first, partial]) expect(frame.sent).not.toBe('read')
    } finally { second.resolve({}); third.resolve({}); harness.cleanup(); readSeqs.mockReset() }
  })

  it.each(['user2', null])('forgets warm group reads on a roster change, window removal and switching account to %s', async id => {
    const { useChatWindowCache } = await import('../../../../apps/desktop/src/store/chatWindowPublication')
    const { announceRoomChange } = await import('../../../../apps/desktop/src/lib/roomChanges')
    const harness = createReactHarness()
    const groups = { current: [{ ...chatA, kind: 'group' as const }] }
    let owner!: ReturnType<typeof useChatWindowCache>['cache']
    function Owner({ viewer }: { viewer: string | null }) {
      owner = useChatWindowCache(viewer, groups).cache
      return null
    }
    try {
      await harness.render(createElement(Owner, { viewer: 'user1' }))
      const before = owner
      const close = () => {
        before.set('chatA', [msgA1])
        const leave = before.subscribe('chatA', () => {})
        before.patchView('chatA', { memberReadSeqs: { a1: 3 } })
        leave()
        expect(before.view('chatA', {}).memberReadSeqs).toEqual({ a1: 3 })
      }
      close()
      // A roster event its seed cannot carry on from (no version kept here, no seats): unknown now, so it goes.
      announceRoomChange('user1', 'chatA', 'roster', 1)
      expect(before.view('chatA', {}).memberReadSeqs).toEqual({})
      close()
      before.delete('chatA')
      expect(before.view('chatA', {}).memberReadSeqs).toEqual({})
      close()
      before.clear()
      expect(before.view('chatA', {}).memberReadSeqs).toEqual({})
      close()
      await harness.render(createElement(Owner, { viewer: id }))
      expect(before.view('chatA', {}).memberReadSeqs).toEqual({})
      expect(owner.view('chatA', {}).memberReadSeqs).toEqual({})
    } finally { harness.cleanup() }
  })

  it('does not attach the previous chat’s watermarks to bodies painted before the new watermarks arrive', async () => {
    network.resolve()
    const watermarks = deferred<Record<string, number>>()
    readSeqs.mockImplementation((chatId) => chatId === 'chatA' ? Promise.resolve({ a1: 99 }) : watermarks.promise)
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
      await vi.waitFor(() => expect(channelListeners.get('chat:chatA|*')?.size).toBe(1), WAIT)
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
    freshLink()
    clearMessageWindows('user1')
    initializeMessageWindows('user1')
    localStorage.clear()
    network = deferred<void>()
    network.resolve()
    shell.notificationState = 'prompt'
    shell.askNotifications.mockClear()
    list.reset()
    list.rows = [chatA, chatB]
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

// @@@roster-delta: who sits in a room changes with its roster event's seats, at once; the reads go on; nothing is read.
// Strengthened from #5475's cases (Dot's six, the two interleavings, a join at the first open): every frame drawn is a
// right ring (no empty one, none held back on the ordinary path, no 0/2 → 2/3 jump) and a join or leave reads nothing.
describe('roster deltas keep the rings current with no read', () => {
  const came = (id: string, read = 0, joined: number | null = 2) => ({ user_id: id, type: 'human', left: false, role: 'member', listen_mode: 'active', last_read_seq: read, joined_seq: joined })
  const gone = (id: string) => ({ user_id: id, type: 'human', left: true })
  const mine = (id: string, chatId: string, seq: number) => message({ id, chat_id: chatId, seq, sender_user_id: 'user1', is_mine: true, content: id, to_user_ids: [] })

  beforeEach(async () => {
    freshLink()
    clearMessageWindows('user1')
    initializeMessageWindows('user1')
    shell.channelReady = true
    vi.mocked(openConversation).mockClear()
    vi.mocked(conversationEventsSince).mockClear()
    network = deferred<void>()
    vi.mocked(chatService.getMessages).mockClear().mockImplementation(async (id) => { await network.promise; return messagesByChat[id] ?? [] })
    rosterV.current = 0
    joinSeqs.mockReset().mockReturnValue({})
    standing.clear()
    list.reset()
    const actual = await vi.importActual<typeof import('../../../../apps/desktop/src/lib/imRepository')>('../../../../apps/desktop/src/lib/imRepository')
    repository = await actual.openImRepository('user1', { adapter: createMemoryLocalSyncDb() })
    openImRepositoryMock.mockReset()
    openImRepositoryMock.mockResolvedValue(repository)
  })

  /** A group with my messages, opened once: its first answer `first` (joins `joins`). */
  async function opened(id: string, rows: MessageItem[], first: Record<string, number>, joins: Record<string, number> = {}) {
    const { deriveReadReceipt, deriveMessageSendState } = await import('@gugu/core/shared/ui/messageState')
    list.rows = [{ ...chatA, id, kind: 'group' }]
    messagesByChat = { [id]: rows }
    network.resolve()
    readSeqs.mockReset().mockImplementation(async chatId => chatId === id ? first : {})
    joinSeqs.mockReset().mockImplementation(chatId => chatId === id ? joins : {})
    const harness = await mount()
    const ring = (frame: Frame, messageId: string) => {
      const row = frame.messages.find(m => m.id === messageId)
      if (!row) return 'absent'
      const facts = { agentIds: new Set<string>(), wakes: new Map(), joins: frame.memberJoinSeqs }
      const receipt = deriveReadReceipt(row, frame.memberReadSeqs, facts)
      return receipt ? `${receipt.readCount}/${receipt.totalRecipients}${deriveMessageSendState(row, frame.memberReadSeqs, facts) === 'read' ? ' read' : ''}` : 'none'
    }
    const fire = (event: string, payload: unknown) => act(async () => { for (const receive of channelListeners.get('chat:' + id + '|*')!) receive(payload, event) })
    await act(async () => { select(id) })
    await act(async () => { await conversationOpened('user1', id) })
    const from = framesOf(id).length - 1
    return {
      harness, fire,
      ring: (messageId: string) => ring(framesOf(id).at(-1)!, messageId),
      /** Every ring drawn since the first answer. */
      drawn: (messageId: string) => [...new Set(framesOf(id).slice(from).map(frame => ring(frame, messageId)))],
      opens: () => vi.mocked(openConversation).mock.calls.filter(call => call[1] === id).length,
      roster: (v: number, seats?: unknown[]) => fire('room', seats ? { kind: 'roster', v, seats } : { kind: 'roster', v }),
      read: (member: string, seq: number) => fire('read', { user_id: member, last_read_seq: seq }),
    }
  }

  it('a join: messages from before keep their ring exactly, later ones count the newcomer; nothing is read', async () => {
    const id = 'delta-join'
    const g = await opened(id, [mine('m2', id, 2)], { a: 2, b: 1 })
    try {
      expect(g.ring('m2')).toBe('1/2')
      await g.roster(1, [came('new', 0, 2)])
      expect(g.ring('m2')).toBe('1/2')
      await g.read('b', 2)
      expect(g.ring('m2')).toBe('2/2 read') // the very next frame: nothing held back on the ordinary path
      await act(async () => { await seed([mine('m3', id, 3)]) })
      await vi.waitFor(() => expect(g.ring('m3')).toBe('0/3'), WAIT)
      for (const member of ['a', 'b']) await g.read(member, 3)
      expect(g.ring('m3')).toBe('2/3')
      await g.read('new', 3)
      expect(g.ring('m3')).toBe('3/3 read')
      expect(g.drawn('m2')).toEqual(['1/2', '2/2 read'])
      expect(g.opens()).toBe(1)
      expect(conversationEventsSince).not.toHaveBeenCalled()
    } finally { g.harness.cleanup(); readSeqs.mockReset() }
  })

  it('a member from before the server knew joins (joined_seq null) counts as always there', async () => {
    const id = 'delta-old-member'
    const g = await opened(id, [mine('m2', id, 2)], { a: 2, b: 1 })
    try {
      await g.roster(1, [came('c', 0, null)])
      expect(g.ring('m2')).toBe('1/3')
      expect(g.opens()).toBe(1)
    } finally { g.harness.cleanup(); readSeqs.mockReset() }
  })

  it('a leave, and a leave then a join one version apart: the ring moves at once and never shows the newcomer on old messages', async () => {
    const id = 'delta-leave-join'
    const g = await opened(id, [mine('m2', id, 2)], { a: 2, b: 1, d: 1 })
    try {
      expect(g.ring('m2')).toBe('1/3')
      await g.roster(1, [gone('d')])
      expect(g.ring('m2')).toBe('1/2')
      await g.roster(2, [came('c', 0, 2)])
      await g.read('b', 2)
      expect(g.ring('m2')).toBe('2/2 read')
      expect(g.drawn('m2')).toEqual(['1/3', '1/2', '2/2 read'])
      expect(g.opens()).toBe(1)
    } finally { g.harness.cleanup(); readSeqs.mockReset() }
  })

  it('joined and read in one transaction: the read comes first and is not counted, the seat carries it', async () => {
    const id = 'delta-same-transaction'
    const g = await opened(id, [mine('m2', id, 2)], { a: 2, b: 1 })
    try {
      await g.read('new', 2)
      expect(g.ring('m2')).toBe('1/2')
      await g.roster(1, [came('new', 2, 1)])
      expect(g.ring('m2')).toBe('2/3')
      expect(sharedAccess.read(id).memberReadSeqs).toMatchObject({ new: 2 })
      expect(g.opens()).toBe(1)
    } finally { g.harness.cleanup(); readSeqs.mockReset() }
  })

  it('the head channel saying the roster moved first changes nothing drawn; the room event does', async () => {
    const { announceRosterChanges } = await import('../../../../apps/desktop/src/lib/rosterChanges')
    const id = 'delta-head-first'
    const g = await opened(id, [mine('m2', id, 2)], { a: 2, b: 1 })
    try {
      const before = framesOf(id).at(-1)!.memberReadSeqs
      await act(async () => { announceRosterChanges('user1', [{ chatId: id, memberId: 'new', left: false }]) })
      expect(framesOf(id).at(-1)!.memberReadSeqs).toBe(before)
      await g.roster(1, [came('new', 0, 1)])
      await g.read('b', 2)
      expect(g.ring('m2')).toBe('2/3') // never 2/2: the newcomer is in it before the old member's read lands
      expect(g.drawn('m2')).toEqual(['1/2', '1/3', '2/3'])
      expect(g.opens()).toBe(1)
    } finally { g.harness.cleanup(); readSeqs.mockReset() }
  })

  it('a seat taken again reads from its new seat, not the old one', async () => {
    const id = 'delta-rejoin'
    const g = await opened(id, [mine('m2', id, 2)], { a: 2, b: 5 })
    try {
      expect(g.ring('m2')).toBe('2/2 read')
      await g.roster(1, [gone('b')])
      await g.roster(2, [came('b', 0, 6)])
      expect(sharedAccess.read(id).memberReadSeqs).toMatchObject({ b: 0 })
      expect(g.ring('m2')).toBe('1/1 read')
      await act(async () => { await seed([mine('m7', id, 7)]) })
      await vi.waitFor(() => expect(g.ring('m7')).toBe('0/2'), WAIT)
      expect(g.opens()).toBe(1)
    } finally { g.harness.cleanup(); readSeqs.mockReset() }
  })

  it.each([
    ['a skipped version', 2, [came('new', 0, 2)]],
    ['no seats (more than 32)', 1, undefined],
  ])('%s is read once; until it answers no ring newly fills, then the answer is drawn', async (_case, v, seats) => {
    const id = 'delta-gap-' + v
    const answer = deferred<Record<string, number>>()
    const g = await opened(id, [mine('m2', id, 2)], { a: 2, b: 1 })
    readSeqs.mockImplementation(async chatId => chatId === id ? answer.promise : {})
    joinSeqs.mockImplementation((chatId): Record<string, number> => chatId === id ? { new: 2 } : {})
    try {
      rosterV.current = v
      await g.roster(v, seats)
      await vi.waitFor(() => expect(g.opens()).toBe(2), WAIT)
      await g.read('b', 2)
      expect(g.ring('m2')).toBe('1/2')
      await act(async () => { answer.resolve({ a: 2, b: 1, new: 0 }); await conversationOpened('user1', id) })
      await vi.waitFor(() => expect(g.ring('m2')).toBe('2/2 read'), WAIT)
      await g.roster(v + 1, [gone('new')])
      expect(g.opens()).toBe(2)
    } finally { answer.resolve({}); g.harness.cleanup(); readSeqs.mockReset() }
  })

  it('one event swapping members (one leaves, one joins): as many people, not the same ones, at once', async () => {
    const id = 'delta-swap'
    const g = await opened(id, [mine('m2', id, 2)], { a: 2, b: 1, d: 2 })
    try {
      expect(g.ring('m2')).toBe('2/3')
      await g.roster(1, [came('c', 0, 1), gone('d')])
      expect(g.ring('m2')).toBe('1/3')
      await g.read('b', 2)
      await g.read('c', 2)
      expect(g.ring('m2')).toBe('3/3 read')
      expect(g.drawn('m2')).toEqual(['2/3', '1/3', '3/3 read']) // distinct rings drawn, in order
      expect(g.opens()).toBe(1)
    } finally { g.harness.cleanup(); readSeqs.mockReset() }
  })

  it('a join while the first open is out: the event waits for that answer, then applies on top of it or is dropped as in it', async () => {
    const { deriveReadReceipt } = await import('@gugu/core/shared/ui/messageState')
    for (const [id, answerV, eventV, expected] of [['delta-first-after', 0, 1, 3], ['delta-first-in', 1, 1, 3]] as const) {
      list.rows = [{ ...chatA, id, kind: 'group' }]
      messagesByChat = { [id]: [mine('m2', id, 2)] }
      network.resolve()
      const answer = deferred<Record<string, number>>()
      readSeqs.mockReset().mockImplementation(async chatId => chatId === id ? answer.promise : {})
      rosterV.current = answerV
      const harness = await mount()
      try {
        await act(async () => { select(id) })
        await vi.waitFor(() => expect(vi.mocked(openConversation).mock.calls.some(call => call[1] === id)).toBe(true), WAIT)
        await act(async () => { for (const receive of channelListeners.get('chat:' + id + '|*')!) receive({ kind: 'roster', v: eventV, seats: [came('new', 0, 1)] }, 'room') })
        // The answer at version 1 already has the newcomer; the one at 0 does not, and the event adds them.
        await act(async () => { answer.resolve(answerV === 1 ? { a: 2, b: 1, new: 0 } : { a: 2, b: 1 }); await conversationOpened('user1', id) })
        const frame = framesOf(id).at(-1)!
        const row = frame.messages.find(m => m.id === 'm2')!
        expect(deriveReadReceipt(row, frame.memberReadSeqs, { agentIds: new Set(), wakes: new Map(), joins: frame.memberJoinSeqs })?.totalRecipients).toBe(expected)
        expect(vi.mocked(openConversation).mock.calls.filter(call => call[1] === id)).toHaveLength(1)
      } finally { answer.resolve({}); harness.cleanup(); readSeqs.mockReset(); vi.mocked(openConversation).mockClear() }
    }
  })

  // What the channel says while an open is out comes after that open's answer, in the order it came (Q1277).
  async function answerAfter(id: string, rows: MessageItem[], said: (fire: (event: string, payload: unknown) => Promise<void>) => Promise<void>,
    answer: { v: number; reads: Record<string, number>; joins?: Record<string, number> }, first?: Record<string, number>) {
    const { deriveReadReceipt, deriveMessageSendState } = await import('@gugu/core/shared/ui/messageState')
    list.rows = [{ ...chatA, id, kind: 'group' }]
    messagesByChat = { [id]: rows }
    network.resolve()
    const out = deferred<Record<string, number>>()
    let n = 0
    readSeqs.mockReset().mockImplementation(async chatId => chatId !== id ? {} : ++n === 1 && first ? first : out.promise)
    joinSeqs.mockReset().mockImplementation(chatId => chatId === id ? answer.joins ?? {} : {})
    const harness = await mount()
    const fire = (event: string, payload: unknown) => act(async () => { for (const receive of channelListeners.get('chat:' + id + '|*')!) receive(payload, event) })
    await act(async () => { select(id) })
    if (first) await act(async () => { await conversationOpened('user1', id) })
    await vi.waitFor(() => expect(n).toBe(first ? 1 : 1), WAIT)
    rosterV.current = answer.v
    await said(fire)
    await act(async () => { out.resolve(answer.reads); await out.promise })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    const ring = (messageId: string) => {
      const frame = framesOf(id).at(-1)!, row = frame.messages.find(m => m.id === messageId)!
      const facts = { agentIds: new Set<string>(), wakes: new Map(), joins: frame.memberJoinSeqs }
      const receipt = deriveReadReceipt(row, frame.memberReadSeqs, facts)!
      return `${receipt.readCount}/${receipt.totalRecipients}${deriveMessageSendState(row, frame.memberReadSeqs, facts) === 'read' ? ' read' : ''}`
    }
    return { harness, ring, n: () => n, out, reads: () => sharedAccess.read(id).memberReadSeqs }
  }

  it('a repair out: one leaves and one joins after its snapshot, then a read; all of it lands on the answer', async () => {
    const id = 'q-repair-swap'
    const g = await answerAfter(id, [mine('m2', id, 2), mine('m3', id, 3)], async fire => {
      await fire('room', { kind: 'roster', v: 1 }) // no seats: repaired, its snapshot at v1
      await vi.waitFor(() => expect(vi.mocked(openConversation).mock.calls.filter(call => call[1] === id)).toHaveLength(2), WAIT)
      await fire('room', { kind: 'roster', v: 2, seats: [gone('b')] })
      await fire('room', { kind: 'roster', v: 3, seats: [came('c', 0, 2)] })
      await fire('read', { user_id: 'a', last_read_seq: 3 })
    }, { v: 1, reads: { a: 2, b: 3 } }, { a: 2, b: 1 })
    try {
      await vi.waitFor(() => expect(g.reads()).toEqual({ a: 3, c: 0 }), WAIT) // the answer lands through the store's queue
      expect(g.ring('m2')).toBe('1/1 read') // c joined at 2: not theirs; b left
      expect(g.ring('m3')).toBe('1/2')
    } finally { g.out.resolve({}); g.harness.cleanup(); readSeqs.mockReset() }
  })

  it('a first open out: an old read, a leave and a rejoin its answer covers; the old seat\'s read is not carried', async () => {
    const id = 'q-rejoin-covered'
    const g = await answerAfter(id, [mine('m2', id, 2), mine('m6', id, 6)], async fire => {
      await fire('read', { user_id: 'x', last_read_seq: 9 })
      await fire('room', { kind: 'roster', v: 1, seats: [gone('x')] })
      await fire('room', { kind: 'roster', v: 2, seats: [came('x', 0, 5)] })
    }, { v: 2, reads: { a: 2, x: 0 }, joins: { x: 5 } })
    try {
      await vi.waitFor(() => expect(g.reads()).toEqual({ a: 2, x: 0 }), WAIT) // the answer lands through the store's queue
      expect(g.ring('m6')).toBe('0/2')
      expect(g.n()).toBe(1)
    } finally { g.out.resolve({}); g.harness.cleanup(); readSeqs.mockReset() }
  })

  it('a first open out: a read then a leave its answer covers; the one who left does not come back', async () => {
    const id = 'q-leave-covered'
    const g = await answerAfter(id, [mine('m2', id, 2)], async fire => {
      await fire('read', { user_id: 'b', last_read_seq: 2 })
      await fire('room', { kind: 'roster', v: 1, seats: [gone('b')] })
    }, { v: 1, reads: { a: 1 } })
    try {
      await vi.waitFor(() => expect(g.reads()).toEqual({ a: 1 }), WAIT) // the answer lands through the store's queue
      expect(g.ring('m2')).toBe('0/1')
    } finally { g.out.resolve({}); g.harness.cleanup(); readSeqs.mockReset() }
  })

  it('an answer covering part of what came: the covered event is not applied again, the next one is, once', async () => {
    const id = 'q-partly-covered'
    const g = await answerAfter(id, [mine('m3', id, 3)], async fire => {
      await fire('room', { kind: 'roster', v: 1, seats: [came('c', 0, 1)] })
      await fire('read', { user_id: 'c', last_read_seq: 3 })
      await fire('room', { kind: 'roster', v: 2, seats: [came('d', 0, 1)] })
      await fire('read', { user_id: 'd', last_read_seq: 3 })
    }, { v: 1, reads: { a: 3, c: 1 }, joins: { c: 1 } })
    try {
      await vi.waitFor(() => expect(g.reads()).toEqual({ a: 3, c: 3, d: 3 }), WAIT) // the answer lands through the store's queue
      expect(g.ring('m3')).toBe('3/3 read')
      expect(g.n()).toBe(1)
    } finally { g.out.resolve({}); g.harness.cleanup(); readSeqs.mockReset() }
  })

  it('a repair answered from before the roster that asked for it draws no full ring; the next answer on the clock is drawn (Q1298)', async () => {
    const id = 'q-older-answer'
    const g = await opened(id, [mine('m2', id, 2)], { a: 1, b: 2 })
    const stale = deferred<Record<string, number>>(), fresh = deferred<Record<string, number>>()
    let n = 0
    readSeqs.mockReset().mockImplementation(async chatId => chatId !== id ? {} : ++n === 1 ? stale.promise : fresh.promise)
    joinSeqs.mockReset().mockImplementation((chatId): Record<string, number> => chatId === id && n > 1 ? { c: 2 } : {})
    try {
      await g.roster(2, [came('c', 0, 2)]) // a skipped version: repaired, at least v2
      await vi.waitFor(() => expect(n).toBe(1), WAIT)
      await act(async () => { await arrive(mine('m3', id, 3)) })
      messagesByChat[id] = [mine('m2', id, 2), mine('m3', id, 3)]
      await g.read('a', 3); await g.read('b', 3)
      rosterV.current = 0 // a replica behind
      await act(async () => { stale.resolve({ a: 1, b: 2 }); await stale.promise })
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
      expect(isConversationCurrent('user1', id)).toBe(false)
      rosterV.current = 2
      await vi.waitFor(() => expect(n).toBe(2), { timeout: 3_000 })
      await act(async () => { fresh.resolve({ a: 1, b: 2, c: 0 }); await conversationOpened('user1', id) })
      await vi.waitFor(() => expect(g.ring('m3')).toBe('2/3'), WAIT)
      expect(g.drawn('m3').filter(ring => ring.endsWith('read'))).toEqual([]) // no frame drew it as read by all
    } finally { stale.resolve({}); fresh.resolve({}); g.harness.cleanup(); readSeqs.mockReset() }
  })

  // Q1304: whatever opens it again (a view change here), an answer older than the roster this client applied, or heard and
  // dropped, is not taken.
  it.each(['view change after a join', 'more than kept during the open'])('an answer older than what was applied or dropped draws no full ring (%s); the next answer is drawn', async mode => {
    const id = 'q-floor-' + mode.split(' ')[0]
    const g = await opened(id, [mine('m2', id, 2)], { a: 1, b: 2 })
    const answers: Array<ReturnType<typeof deferred<Record<string, number>>>> = []
    readSeqs.mockReset().mockImplementation(async chatId => { if (chatId !== id) return {}; const next = deferred<Record<string, number>>(); answers.push(next); return next.promise })
    joinSeqs.mockReset().mockImplementation((chatId): Record<string, number> => chatId === id && rosterV.current > 0 ? { c: 2 } : {})
    const viewChanged = () => act(async () => { for (const receive of channelListeners.get('user:user1|row')!) receive({ chat_id: id }, 'row') })
    const answer = (reads: Record<string, number>) => act(async () => { answers.at(-1)!.resolve(reads); await answers.at(-1)!.promise })
    try {
      if (mode.startsWith('view')) await g.roster(1, [came('c', 0, 2)])
      await viewChanged()
      await vi.waitFor(() => expect(answers).toHaveLength(1), WAIT)
      if (!mode.startsWith('view')) {
        await g.roster(1, [came('c', 0, 2)])
        await act(async () => { for (let i = 0; i < 1_000; i++) for (const receive of channelListeners.get('chat:' + id + '|*')!) receive({ user_id: 'b', last_read_seq: 2 }, 'read') })
        await answer({ a: 1, b: 2 }) // as of v0, before what was dropped: taken, then read again for v1
        await vi.waitFor(() => expect(answers).toHaveLength(2), WAIT)
      }
      await act(async () => { await arrive(mine('m3', id, 3)) })
      messagesByChat[id] = [mine('m2', id, 2), mine('m3', id, 3)]
      await g.read('a', 3); await g.read('b', 3)
      await answer({ a: 1, b: 2 }) // a replica behind: v0
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
      expect(isConversationCurrent('user1', id)).toBe(false)
      rosterV.current = 1
      const asked = answers.length
      await vi.waitFor(() => expect(answers.length).toBe(asked + 1), { timeout: 3_000 })
      await answer({ a: 3, b: 3, c: 0 })
      await vi.waitFor(() => expect(g.ring('m3')).toBe('2/3'), WAIT)
      expect(g.drawn('m3').filter(ring => ring.endsWith('read'))).toEqual([])
    } finally { for (const one of answers) one.resolve({}); g.harness.cleanup(); readSeqs.mockReset() }
  })

  // Q1311: the floor is the account's (its roster cell), so a line built again (away and back, or after a version the head
  // channel brought while it was closed) still refuses an older answer. Here the cell is fed as the account list feeds it:
  // every version a line says (applied or heard), and the head channel's.
  it.each(['away and back after a join', 'a head version while closed'])('a line built again takes no answer older than the account\'s roster (%s)', async mode => {
    const { bindRosters } = await import('../../../../apps/desktop/src/lib/rosterChanges')
    const { subscribeRoomChanges } = await import('../../../../apps/desktop/src/lib/roomChanges')
    const versions = new Map<string, number>()
    const heard = subscribeRoomChanges((_viewer, chatId, kind, v) => { if (kind === 'roster') versions.set(chatId, Math.max(versions.get(chatId) ?? -1, v)) })
    const unbind = bindRosters('user1', { failed: () => false, get: () => undefined, look: () => () => undefined, read: async () => null, stop: () => undefined,
      version: chatId => versions.get(chatId) ?? -1 })
    const id = 'q-account-floor-' + mode.split(' ')[0]
    const g = await opened(id, [mine('m2', id, 2)], { a: 1, b: 2 })
    const answers: Array<ReturnType<typeof deferred<Record<string, number>>>> = []
    try {
      const head = mode.startsWith('a head')
      if (!head) await g.roster(1, [came('c', 0, 2)])
      await act(async () => { select(null) })
      if (head) versions.set(id, 1) // the head channel said v1 (c joined) while no line was open
      readSeqs.mockReset().mockImplementation(async chatId => { if (chatId !== id) return {}; const next = deferred<Record<string, number>>(); answers.push(next); return next.promise })
      joinSeqs.mockReset().mockImplementation((chatId): Record<string, number> => chatId === id && rosterV.current > 0 ? { c: 2 } : {})
      messagesByChat[id] = [mine('m2', id, 2), mine('m3', id, 3)]
      rosterV.current = 0 // a replica behind
      await act(async () => { select(id) })
      await vi.waitFor(() => expect(answers).toHaveLength(1), WAIT)
      await g.read('a', 3); await g.read('b', 3)
      await act(async () => { answers[0]!.resolve({ a: 1, b: 2 }); await answers[0]!.promise })
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
      expect(isConversationCurrent('user1', id)).toBe(false)
      rosterV.current = 1
      await vi.waitFor(() => expect(answers).toHaveLength(2), { timeout: 3_000 })
      await act(async () => { answers[1]!.resolve({ a: 3, b: 3, c: 0 }); await conversationOpened('user1', id) })
      await vi.waitFor(() => expect(g.ring('m3')).toBe('2/3'), WAIT)
      expect(g.drawn('m3').filter(ring => ring.endsWith('read'))).toEqual([])
    } finally { for (const one of answers) one.resolve({}); heard(); unbind(); g.harness.cleanup(); readSeqs.mockReset() }
  })

  // The floor is asked once the account's store is open, before the request goes: at a cold start (a line attached before
  // the store opened) and while its opening fails and is retried, the stored roster version is already the floor.
  it.each(['cold start', 'store opening failed once'])('the first open after a %s takes no answer older than the stored roster', async mode => {
    const { bindRosters } = await import('../../../../apps/desktop/src/lib/rosterChanges')
    const { requests } = await import('../../../../apps/desktop/src/lib/connection/clock')
    const id = 'q-store-floor-' + mode.split(' ')[0]
    list.rows = [{ ...chatA, id, kind: 'group' }]
    messagesByChat = { [id]: [mine('m2', id, 2), mine('m3', id, 3)] }
    network.resolve()
    let unbind = () => {}
    // Opening the store makes the account's list, which restores its stored rosters (here: this room at v1).
    const opened = () => { unbind = bindRosters('user1', { failed: () => false, get: () => undefined, look: () => () => undefined, read: async () => null,
      stop: () => undefined, version: chatId => chatId === id ? 1 : -1 }); return repository }
    const store = deferred<void>()
    let tries = 0
    openImRepositoryMock.mockReset().mockImplementation(async () => {
      tries += 1
      if (mode === 'cold start') { await store.promise; return opened() }
      if (tries === 1) throw new Error('store busy')
      return opened()
    })
    const answers: Array<ReturnType<typeof deferred<Record<string, number>>>> = []
    readSeqs.mockReset().mockImplementation(async chatId => { if (chatId !== id) return {}; const next = deferred<Record<string, number>>(); answers.push(next); return next.promise })
    joinSeqs.mockReset().mockImplementation((chatId): Record<string, number> => chatId === id && rosterV.current > 0 ? { c: 2 } : {})
    const harness = createReactHarness()
    await renderWithAppProviders(harness, createElement(ChatProvider, null, createElement(Probe), createElement(Selector)), { auth: { id: 'user1' } })
    try {
      await act(async () => { select(id) }) // the line is attached before the store is open
      rosterV.current = 0 // a replica behind the stored roster
      if (mode === 'cold start') await act(async () => { store.resolve(); await store.promise })
      await vi.waitFor(() => expect(answers).toHaveLength(1), { timeout: 4_000 })
      await act(async () => { answers[0]!.resolve({ a: 3, b: 3 }); await answers[0]!.promise })
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
      expect(isConversationCurrent('user1', id)).toBe(false)
      for (const frame of framesOf(id)) expect(frame.memberReadSeqs).not.toEqual({ a: 3, b: 3 }) // the v0 answer not drawn
      rosterV.current = 1
      // In this harness an unrelated read (readableTopic) fails its network and marks the link down, which parks every retry
      // until the link is back (@@@parked); here it comes back, with the retry kept (freshLink would clear the clock).
      expect(requests.waiting('conversation:' + id)).toBe(true)
      link.socketEnded(false, link.proofs()); link.os(true)
      await vi.waitFor(() => expect(answers).toHaveLength(2), { timeout: 4_000 })
      await act(async () => { answers[1]!.resolve({ a: 3, b: 3, c: 0 }); await conversationOpened('user1', id) })
      await vi.waitFor(() => expect(sharedAccess.read(id).memberReadSeqs).toEqual({ a: 3, b: 3, c: 0 }), WAIT)
      for (const frame of framesOf(id)) expect(frame.memberReadSeqs).not.toEqual({ a: 3, b: 3 }) // the v0 answer never drawn
    } finally { store.resolve(); for (const one of answers) one.resolve({}); unbind(); harness.cleanup(); readSeqs.mockReset() }
  })

  // mac1: a join and a leave while the window was closed left the reopened window ringless for 2.2 s (its seed was dropped).
  // Now the seed moves with the room's roster events while closed; only one it cannot carry on from drops it.
  it.each(['a join and a leave', 'more than 32 seats'])('%s while the window is closed: the reopened window draws right at once, never full early', async mode => {
    const { deriveReadReceipt, deriveMessageSendState } = await import('@gugu/core/shared/ui/messageState')
    const { announceRoomChange } = await import('../../../../apps/desktop/src/lib/roomChanges')
    const id = 'q-warm-seats-' + mode.split(' ')[0]
    const g = await opened(id, [mine('m2', id, 2), mine('m3', id, 3)], { a: 2, b: 1 })
    const answer = deferred<Record<string, number>>()
    try {
      await act(async () => { select(null) })
      const seats = mode.startsWith('a join') ? [came('c', 0, 2), gone('b')] : undefined
      await act(async () => { announceRoomChange('user1', id, 'roster', 1, seats as never) }) // as the head channel says it (listRead)
      readSeqs.mockReset().mockImplementation(async chatId => chatId === id ? answer.promise : {})
      joinSeqs.mockReset().mockImplementation((chatId): Record<string, number> => chatId === id ? { c: 2 } : {})
      rosterV.current = 1
      frames.length = 0
      await act(async () => { select(id) })
      const ring = (frame: Frame, messageId: string) => {
        const row = frame.messages.find(m => m.id === messageId)
        if (!row) return 'absent'
        const facts = { agentIds: new Set<string>(), wakes: new Map(), joins: frame.memberJoinSeqs }
        const receipt = deriveReadReceipt(row, frame.memberReadSeqs, facts)
        return receipt?.totalRecipients ? `${receipt.readCount}/${receipt.totalRecipients}${deriveMessageSendState(row, frame.memberReadSeqs, facts) === 'read' ? ' read' : ''}` : 'none'
      }
      const before = framesOf(id).filter(frame => frame.messages.some(m => m.id === 'm3')).map(frame => ring(frame, 'm3'))
      if (mode.startsWith('a join')) {
        expect(new Set(before)).toEqual(new Set(['0/2'])) // a and c (b left), from the first frame
        expect(framesOf(id)[0]!.memberReadSeqs).toEqual({ a: 2, c: 0 })
      }
      else expect(before.filter(r => r.endsWith('read'))).toEqual([]) // unknown: no ring, and never full
      await act(async () => { answer.resolve({ a: 3, c: 3 }); await conversationOpened('user1', id) })
      await vi.waitFor(() => expect(g.ring('m3')).toBe('2/2 read'), WAIT)
    } finally { answer.resolve({}); g.harness.cleanup(); readSeqs.mockReset() }
  })

  // Q1320 P2: a whole read of the roster saw a leave while the window was closed, its seat event not here yet. The seed is
  // as of an older roster than the account knows: not drawn (never a wrong count) until the line writes; the seat event
  // moves it and it is drawn; nothing moved, it is drawn at once.
  it.each(['a whole read saw a leave', 'the seat event came', 'nothing moved'])('a closed window\'s seed, %s: never drawn with someone who left', async mode => {
    const { bindRosters } = await import('../../../../apps/desktop/src/lib/rosterChanges')
    const { announceRoomChange } = await import('../../../../apps/desktop/src/lib/roomChanges')
    let known = 0
    const unbind = bindRosters('user1', { failed: () => false, get: () => undefined, look: () => () => undefined, read: async () => null, stop: () => undefined, version: () => known })
    const id = 'q-seed-known-' + mode.split(' ')[1]
    const g = await opened(id, [mine('m2', id, 2), mine('m3', id, 3)], { a: 3, b: 1 })
    const answer = deferred<Record<string, number>>()
    try {
      expect(g.ring('m3')).toBe('1/2')
      await act(async () => { select(null) })
      if (mode !== 'nothing moved') known = 1 // the account's roster cell is at v1: a left
      if (mode === 'the seat event came') await act(async () => { announceRoomChange('user1', id, 'roster', 1, [gone('a')] as never) })
      readSeqs.mockReset().mockImplementation(async chatId => chatId === id ? answer.promise : {})
      rosterV.current = known
      frames.length = 0
      await act(async () => { select(id) })
      const { deriveReadReceipt } = await import('@gugu/core/shared/ui/messageState')
      const before = framesOf(id).flatMap(frame => {
        const row = frame.messages.find(m => m.id === 'm3')
        const receipt = row && deriveReadReceipt(row, frame.memberReadSeqs, { agentIds: new Set<string>(), wakes: new Map(), joins: frame.memberJoinSeqs })
        return row ? [receipt?.totalRecipients ? `${receipt.readCount}/${receipt.totalRecipients}` : 'none'] : []
      })
      expect(before.length).toBeGreaterThan(0)
      expect(new Set(before)).toEqual(new Set([mode === 'a whole read saw a leave' ? 'none' : mode === 'nothing moved' ? '1/2' : '0/1']))
      await act(async () => { answer.resolve(mode === 'nothing moved' ? { a: 3, b: 1 } : { b: 1 }); await conversationOpened('user1', id) })
      await vi.waitFor(() => expect(g.ring('m3')).toBe(mode === 'nothing moved' ? '1/2' : '0/1'), WAIT)
    } finally { answer.resolve({}); unbind(); g.harness.cleanup(); readSeqs.mockReset() }
  })

  // Q1320 round 2 (P2-a): the head channel says someone left while the first open is out, the seat on the conversation's
  // channel late. The answer from before the leave is not caught up at landing: its members and reads are never drawn.
  it('a leave the head says while the first open is out: the answer from before it never draws its count', async () => {
    const { bindRosters } = await import('../../../../apps/desktop/src/lib/rosterChanges')
    const { requests } = await import('../../../../apps/desktop/src/lib/connection/clock')
    const id = 'q-open-head-leave'
    list.rows = [{ ...chatA, id, kind: 'group' }]
    messagesByChat = { [id]: [mine('m2', id, 2), mine('m3', id, 3)] }
    network.resolve()
    let known = 0
    const unbind = bindRosters('user1', { failed: () => false, get: () => undefined, look: () => () => undefined, read: async () => null, stop: () => undefined, version: () => known })
    const answers: Array<ReturnType<typeof deferred<Record<string, number>>>> = []
    readSeqs.mockReset().mockImplementation(async chatId => { if (chatId !== id) return {}; const next = deferred<Record<string, number>>(); answers.push(next); return next.promise })
    const harness = await mount()
    try {
      await act(async () => { select(id) })
      await vi.waitFor(() => expect(answers).toHaveLength(1), { timeout: 4_000 })
      known = 1 // a left (v1), said on the head channel
      await act(async () => { answers[0]!.resolve({ a: 3, b: 1 }); await answers[0]!.promise })
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
      for (const frame of framesOf(id)) expect(frame.memberReadSeqs).not.toEqual({ a: 3, b: 1 })
      rosterV.current = 1
      if (requests.waiting('conversation:' + id)) { link.socketEnded(false, link.proofs()); link.os(true) } // @@@parked, as above
      await vi.waitFor(() => expect(answers).toHaveLength(2), { timeout: 4_000 })
      await act(async () => { answers[1]!.resolve({ b: 1 }); await conversationOpened('user1', id) })
      await vi.waitFor(() => expect(sharedAccess.read(id).memberReadSeqs).toEqual({ b: 1 }), WAIT)
      for (const frame of framesOf(id)) expect(frame.memberReadSeqs).not.toEqual({ a: 3, b: 1 })
    } finally { for (const one of answers) one.resolve({}); unbind(); harness.cleanup(); readSeqs.mockReset() }
  })

  // mac1 on 8c351332: the reopened window drew its seed (nothing known yet), then a whole read of the roster landed with
  // the leave while open_chat was still out; the old count stayed 5.6 s. The drawn seed follows the roster cell now: who
  // left goes at once; someone who came (a whole read has no read or join point for them) leaves it undrawn.
  // mac1 (03f65970): a whole read found a newcomer and the drawn rings went for 12.3 s; Q1320 round 3: an id that left
  // and came back kept its old seat's read. With roster reads (list_rosters' sixth and seventh) the seed follows seat by
  // seat (@@@seed-seat): a seat is told by its join point, or by its join time where none was recorded (@@@seed-join-time).
  // Seats are [user, joined_seq, last_read_seq, joined_at]; the roster at close is the account's when the window closed.
  type Seat = readonly [string, number | null, number, string?]
  const before: Seat[] = [['user1', null, 0, 'T0'], ['a', null, 3, 'T0'], ['b', null, 1, 'T0']]
  it.each([
    { mode: 'a leave', after: [['user1', null, 0, 'T0'], ['b', null, 1, 'T0']], drawn: { b: 1 }, joins: {}, answered: '0/1' },
    { mode: 'a join after the messages', after: [...before, ['c', 3, 0, 'T1']], drawn: { a: 3, b: 1, c: 0 }, joins: { c: 3 }, answered: '1/2' },
    { mode: 'a left and came back, b left', after: [['user1', null, 0, 'T0'], ['a', 3, 0, 'T1']], drawn: { a: 0 }, joins: { a: 3 }, answered: '0/0' },
    // Q1395: the roster version orders who sits, not reads; a's read the line drew (3) is newer than the roster's (2).
    { mode: 'a join, and a read the roster is behind on', after: [['user1', null, 0, 'T0'], ['a', null, 2, 'T0'], ['b', null, 1, 'T0'], ['c', 3, 0, 'T1']], drawn: { a: 3, b: 1, c: 0 }, joins: { c: 3 }, answered: '1/2' },
    { mode: 'a leave, and a read the roster is behind on', after: [['user1', null, 0, 'T0'], ['a', null, 2, 'T0']], drawn: { a: 3 }, joins: {}, answered: '1/1 read' },
    // A backend without roster reads: a leave follows by join times, as dev does; a join cannot be followed.
    { mode: 'a leave, from a backend without roster reads', five: true, after: [['user1', null, 0, 'T0'], ['b', null, 1, 'T0']], drawn: { b: 1 }, joins: {}, answered: '0/1' },
    { mode: 'a join, from a backend without roster reads', five: true, after: [...before, ['c', 3, 0, 'T1']], drawn: {}, joins: {}, answered: '1/3', answers: { a: 3, b: 1, c: 0 } },
    // Q1395 r2: kept on a five-field backend, a left and came back unseen with no join point recorded, b left; the first
    // seven-field read: a's join time changed, so it is another seat (it drew 1/1 read).
    { mode: 'a left and came back unseen across the upgrade, b left', fiveBefore: true, after: [['user1', null, 0, 'T0'], ['a', null, 0, 'T1']], drawn: { a: 0 }, joins: {}, answered: '0/1' },
    // Q1395 r3 (1): the account had a newer roster than the seed when the window closed: no join times are kept from it,
    // so a seat without a join point is taken from the roster (it went hidden, 1/1 read, 0/1).
    { mode: 'a newer roster held at close, a taken again unseen', atClose: [['user1', null, 0, 'T0'], ['a', null, 0, 'T1']], after: [['user1', null, 0, 'T0'], ['a', null, 0, 'T1']], drawn: { a: 0 }, joins: {}, answered: '0/1' },
    // Q1395 r3 (2): no roster held at close (the answer came first); a seat with a join point needs no join time.
    { mode: 'no roster held at close, b left', first: { a: 1 }, atClose: null, after: [['user1', null, 0, 'T0'], ['a', 1, 3, 'T0']], drawn: { a: 3 }, joins: { a: 1 }, answered: '1/1 read' },
  ] as Array<{ mode: string; five?: boolean; fiveBefore?: boolean; first?: Record<string, number>; atClose?: Seat[] | null; after: Seat[]; drawn: Record<string, number>; joins: Record<string, number>; answered: string; answers?: Record<string, number> }>)('a whole read lands with $mode after a reopened window drew its seed', async ({ mode, five, fiveBefore, first, atClose, after, drawn, joins, answered, answers }) => {
    const { bindRosters, announceRosterCells } = await import('../../../../apps/desktop/src/lib/rosterChanges')
    let known = 0, held: Seat[] | null = before, reads = !five && !fiveBefore
    const unbind = bindRosters('user1', { failed: () => false, look: () => () => undefined, read: async () => null, stop: () => undefined, version: () => known,
      get: chatId => held ? ({ chat_id: chatId, v: known, seats: held.map(([user_id, joined_seq, last_read_seq, joined_at]) => ({ user_id, role: 'member' as const, type: 'human', listen_mode: null,
        ...(joined_at ? { joined_at } : {}), ...(reads ? { joined_seq, last_read_seq } : {}) })) }) : undefined })
    const id = 'q-seed-follows-' + mode.replace(/[^a-z]+/g, '-')
    const g = await opened(id, [mine('m2', id, 2), mine('m3', id, 3)], { a: 3, b: 1 }, first)
    const answer = deferred<Record<string, number>>()
    try {
      if (atClose !== undefined) { held = atClose; if (atClose) known = 5 }
      await act(async () => { select(null) })
      readSeqs.mockReset().mockImplementation(async chatId => chatId === id ? answer.promise : {})
      await act(async () => { select(id) })
      if (!atClose) expect(g.ring('m3')).toBe('1/2') // a roster newer than the seed, held at close: not drawn from the first frame
      known = atClose ? 6 : 1; held = after; reads = !five
      await act(async () => { announceRosterCells('user1', [id]) })
      const frame = framesOf(id).at(-1)!
      expect(frame.memberReadSeqs).toEqual(drawn)
      expect(frame.memberJoinSeqs).toEqual(joins)
      rosterV.current = known
      joinSeqs.mockReset().mockImplementation((chatId): Record<string, number> => chatId === id ? joins : {})
      await act(async () => { answer.resolve(answers ?? (Object.keys(drawn).length ? drawn : { b: 1 })); await conversationOpened('user1', id) })
      await vi.waitFor(() => expect(g.ring('m3')).toBe(answered), WAIT)
    } finally { answer.resolve({}); unbind(); g.harness.cleanup(); readSeqs.mockReset() }
  })

  // gugu-supabase #659 and Q1320 round 5: a rejoin can repeat the join time, and with nothing sent between, the join point.
  // At another join point the seat is new and the old read is not carried on; at the same one the further read is kept,
  // and it is at most the join point, so no message after the rejoin is drawn read by them.
  it.each([
    ['at the same join point', 3],
    ['at a later join point (Q1320 round 5: (1, 3) then (3, 0), same joined_at)', 1],
  ] as const)('a whole read with a seat taken again %s: no message after the rejoin is drawn read', async (_name, firstJoin) => {
    const { bindRosters, announceRosterCells } = await import('../../../../apps/desktop/src/lib/rosterChanges')
    const { deriveReadReceipt } = await import('@gugu/core/shared/ui/messageState')
    let known = 0, held: ReadonlyArray<readonly [string, number | null, number]> = [['user1', null, 0], ['a', firstJoin, 3], ['b', null, 1]]
    const unbind = bindRosters('user1', { failed: () => false, look: () => () => undefined, read: async () => null, stop: () => undefined, version: () => known,
      get: chatId => ({ chat_id: chatId, v: known, seats: held.map(([user_id, joined_seq, last_read_seq]) => ({ user_id, role: 'member' as const, type: 'human', listen_mode: null, joined_seq, last_read_seq })) }) })
    const id = 'q-seed-rejoin-' + firstJoin
    const g = await opened(id, [mine('m2', id, 2), mine('m3', id, 3), mine('m4', id, 4)], { a: 3, b: 1 }, { a: firstJoin })
    const answer = deferred<Record<string, number>>()
    const ring = (messageId: string) => {
      const frame = framesOf(id).at(-1)!, row = frame.messages.find(m => m.id === messageId)!
      const receipt = deriveReadReceipt(row, frame.memberReadSeqs, { agentIds: new Set<string>(), wakes: new Map(), joins: frame.memberJoinSeqs })
      return receipt?.totalRecipients ? `${receipt.readCount}/${receipt.totalRecipients}` : 'none'
    }
    try {
      await act(async () => { select(null) })
      readSeqs.mockReset().mockImplementation(async chatId => chatId === id ? answer.promise : {})
      await act(async () => { select(id) })
      expect(ring('m3')).toBe(firstJoin === 1 ? '1/2' : '0/1')
      known = 1; held = [['user1', null, 0], ['a', 3, 0], ['b', null, 1]] // a left and came back at 3: the new seat has read nothing
      await act(async () => { announceRosterCells('user1', [id]) })
      const frame = framesOf(id).at(-1)!
      expect(frame.memberReadSeqs).toEqual({ a: firstJoin === 3 ? 3 : 0, b: 1 })
      expect(frame.memberJoinSeqs).toEqual({ a: 3 })
      expect(ring('m3')).toBe('0/1') // from before a joined: b only
      expect(ring('m4')).toBe('0/2') // after the rejoin: nothing the new seat counts is read
    } finally { answer.resolve({}); unbind(); g.harness.cleanup(); readSeqs.mockReset() }
  })

  // Q1320 round 3: a seat taken again while the window is closed is a new seat in its seed: the event's read and join point,
  // never the old seat's (@@@seed-seat). Each first frame exact; none ever full on an old message.
  it.each([
    ['a left, came back, then read', [[1, [gone('a')]], [2, [came('a', 0, 3)]]], { b: 1, a: 0 }, { a: 3 }],
    ['c came, left, came again', [[1, [came('c', 0, 3)]], [2, [gone('c')]], [3, [came('c', 0, 4)]]], { a: 3, b: 1, c: 0 }, { c: 4 }],
    ['a and b crossed', [[1, [gone('a')]], [2, [gone('b'), came('a', 0, 3)]]], { a: 0 }, { a: 3 }],
    ['past the bound, then a seat taken again', [[1, undefined], [2, [came('a', 0, 3)]]], null, null],
  ] as const)('closed: %s', async (_name, events, reads, joins) => {
    const { announceRoomChange } = await import('../../../../apps/desktop/src/lib/roomChanges')
    const id = 'q-seed-seat-' + _name.split(' ')[0] + _name.length
    const g = await opened(id, [mine('m2', id, 2), mine('m3', id, 3)], { a: 3, b: 1 })
    try {
      await act(async () => { select(null) })
      for (const [v, seats] of events) await act(async () => { announceRoomChange('user1', id, 'roster', v, seats as never) })
      readSeqs.mockReset().mockImplementation(async () => new Promise<Record<string, number>>(() => {}))
      frames.length = 0
      await act(async () => { select(id) })
      const first = framesOf(id).find(frame => frame.messages.some(m => m.id === 'm3'))!
      expect(first.memberReadSeqs).toEqual(reads ?? {})
      expect(first.memberJoinSeqs).toEqual(joins ?? {})
      expect(g.drawn('m3').filter(ring => ring.endsWith('read'))).toEqual([])
    } finally { g.harness.cleanup(); readSeqs.mockReset() }
  })

  it('a window opened again draws its last rings at once, newcomers still out of old messages', async () => {
    const id = 'delta-warm'
    const g = await opened(id, [mine('m2', id, 2)], { a: 2, b: 1 })
    try {
      await g.roster(1, [came('new', 0, 2)])
      await g.read('b', 2)
      await act(async () => { select(null) })
      frames.length = 0
      readSeqs.mockImplementation(async () => new Promise<Record<string, number>>(() => {}))
      await act(async () => { select(id) })
      const first = framesOf(id).find(frame => frame.messages.some(m => m.id === 'm2'))!
      expect(first.memberReadSeqs).toEqual({ a: 2, b: 2, new: 0 })
      expect(first.memberJoinSeqs).toEqual({ new: 2 })
    } finally { g.harness.cleanup(); readSeqs.mockReset() }
  })
})
