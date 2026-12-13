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
const { openImRepositoryMock, shell, channelListeners, standing, readSeqs, rosterV } = vi.hoisted(() => ({
  /** How far each other member has read, in the answer of open_chat. */
  readSeqs: vi.fn(async (_chatId: string): Promise<Record<string, number>> => ({})),
  /** The roster version an open_chat asked now answers at. */
  rosterV: { current: 0 },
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
      const rows = await chatService.getMessages(chatId, viewerId, 'initialLoad', 30)
      const roster = rosterV.current
      const latest = Math.max(0, ...rows.map(row => row.seq))
      await ingestMessages(viewerId, { writes: rows.map(message => ({ type: 'put' as const, message })),
        // As the real answer: a full page reaches back to its oldest row, a short one to the start.
        ranges: latest ? [{ chatId, threadRootId: null, fromSeq: rows.length < 30 ? 1 : Math.min(...rows.map(row => row.seq)), toSeq: latest, ev: latest }] : [] })
      return { ev: latest, latestSeq: latest, viewV: 0, room: { roster, settings: 0, tasks: 0, announcements: 0 },
        reads: await readSeqs(chatId) }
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
const { conversationOpened } = await import('../../../../apps/desktop/src/lib/conversationChannel')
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
      expect(sharedAccess.read(id).memberReadSeqs).toEqual({ b: 4 })
      const partial = state(framesOf(id).at(-1)!)
      // A read of a member of the painted answer advances it; its denominator stays that answer's.
      expect(partial.receipt).toMatchObject(listed ? { readCount: 2, totalRecipients: 3 } : { totalRecipients: 0 })
      await act(async () => { select(null) })
      await act(async () => { second.resolve({ a: 3, b: 2, c: 1 }); await second.promise })
      frames.length = 0
      await act(async () => { select(id) })
      const first = state(framesOf(id)[0]!)
      expect(first.receipt).toMatchObject(listed ? { readCount: 2, totalRecipients: 3 } : { totalRecipients: 0 })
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
    const { announceRosterChanges } = await import('../../../../apps/desktop/src/lib/rosterChanges')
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
      announceRosterChanges('user1', [{ chatId: 'chatA', memberId: null, left: false }])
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

  it('keeps a read conversation’s painted reads through a roster change and a read of someone it does not count', async () => {
    const { useChatWindowCache } = await import('../../../../apps/desktop/src/store/chatWindowPublication')
    const { announceRosterChanges } = await import('../../../../apps/desktop/src/lib/rosterChanges')
    const harness = createReactHarness()
    const groups = { current: [{ ...chatA, kind: 'group' as const }] }
    let cache!: ReturnType<typeof useChatWindowCache>['cache']
    function Owner() {
      cache = useChatWindowCache('user1', groups).cache
      return null
    }
    try {
      await harness.render(createElement(Owner))
      cache.set('chatA', [msgA1])
      const leave = cache.subscribe('chatA', () => {}, () => () => undefined)
      const painted = () => cache.view('chatA', {}).memberReadSeqs
      // Before any complete answer a read paints nothing.
      cache.patchView('chatA', { memberReadSeqs: { a1: 2 } }, 'a1')
      expect(painted()).toEqual({})
      cache.patchView('chatA', { memberReadSeqs: { a1: 3, a2: 1 } })
      const answered = painted()
      expect(answered).toEqual({ a1: 3, a2: 1 })
      // A member who joined reads: not counted, and nothing painted goes away.
      cache.patchView('chatA', { memberReadSeqs: { a1: 3, a2: 1, newcomer: 9 } }, 'newcomer')
      expect(painted()).toBe(answered)
      announceRosterChanges('user1', [{ chatId: 'chatA', memberId: 'newcomer', left: false }])
      expect(painted()).toBe(answered)
      // A counted member still advances.
      cache.patchView('chatA', { memberReadSeqs: { a1: 3, a2: 5, newcomer: 9 } }, 'a2')
      expect(painted()).toEqual({ a1: 3, a2: 5 })
      // The next open is the new denominator.
      cache.patchView('chatA', { memberReadSeqs: { a1: 3, a2: 5, newcomer: 9 } }, null)
      expect(painted()).toEqual({ a1: 3, a2: 5, newcomer: 9 })
      leave()
    } finally { harness.cleanup() }
  })

  // Q1224 (independent cold review): a roster that moved since the drawn answer never certifies every recipient.
  it.each(['newcomer','last-incumbent','inactive','close-before-answer','borrowed','late-old'])('never lets a roster that moved since the drawn answer certify every recipient (%s)', async mode => {
    const { deriveReadReceipt, deriveMessageSendState } = await import('@gugu/core/shared/ui/messageState')
    const { announceRosterChanges } = await import('../../../../apps/desktop/src/lib/rosterChanges')
    const id = 'r1224-' + mode
    list.rows = [{...chatA,id,kind:'group'}]
    messagesByChat = { [id]: [message({ id:'mine2', chat_id:id, seq:2, sender_user_id:'user1', is_mine:true, content:'two', to_user_ids:[] })] }
    network.resolve()
    const second = deferred<Record<string,number>>(), third = deferred<Record<string,number>>()
    let n = 0
    readSeqs.mockReset().mockImplementation(async chatId => {
      if (chatId !== id) return {}
      if (++n === 1) return {a:2, b:1}
      return n === 2 ? second.promise : third.promise
    })
    const h = await mount()
    const facts = { agentIds:new Set<string>(), wakes:new Map() }
    const show = (_phase:string, first=false) => {
      const frame = framesOf(id).at(first ? 0 : -1)!
      const row = frame.messages.find(x=>x.id==='mine2')!
      const painted = frame.memberReadSeqs
      const rr = deriveReadReceipt(row,painted,facts)!
      const state=deriveMessageSendState(row,painted,facts)
      const live=sharedAccess.read(id).memberReadSeqs
      return {painted, live, state, rr}
    }
    const fire = (event:string,payload:unknown) => act(async()=>{
      const listeners=channelListeners.get('chat:'+id+'|*')!
      expect(listeners.size).toBe(1)
      for(const receive of listeners)receive(payload,event)
    })
    const joined = () => act(async()=>{announceRosterChanges('user1',[{chatId:id,memberId:'new',left:false}])})
    const open = async (num:number) => {
      frames.length=0
      await act(async()=>{select(id)})
      await act(async()=>{await vi.waitFor(()=>expect(n).toBe(num),WAIT)})
    }
    const close = () => act(async()=>{select(null)})
    const sendRead = (member:string,seq:number) => fire('read',{user_id:member,last_read_seq:seq})
    try {
      await open(1)
      await act(async()=>{await conversationOpened('user1',id)})
      expect(show('initial').painted).toEqual({a:2,b:1})
      if (mode==='inactive' || mode==='borrowed' || mode==='late-old') {
        await close()
        if (mode==='inactive') await joined()
        await open(2)
        const first=show('first-after-close',true)
        expect(first.live).toEqual({})
        if(mode==='inactive') { expect(first.painted).toEqual({}); return }
        expect(first.painted).toEqual({a:2,b:1})
        await sendRead('new',2)
        await sendRead('a',1)
        const before=show('partial')
        expect(before.live).toEqual({new:2,a:1})
        if(mode==='borrowed') {
          await act(async()=>{second.resolve({b:1,new:1});await conversationOpened('user1',id)})
          expect(show('replaced').painted).toEqual({b:1,new:2})
        } else {
          await close()
          await open(3)
          await act(async()=>{third.resolve({x:3,y:0});await conversationOpened('user1',id)})
          await act(async()=>{second.resolve({stale:7});await second.promise})
          expect(show('late-old-resolved').painted).toEqual({x:3,y:0})
        }
        return
      }
      rosterV.current=1
      await fire('room',{kind:'roster',v:1})
      await act(async()=>{await vi.waitFor(()=>expect(n).toBe(2),WAIT)})
      await joined()
      show('joined-open-pending')
      if(mode==='newcomer') {
        await sendRead('new',2)
        expect(show('newcomer-read').rr.readerIds).not.toContain('new')
      } else {
        await sendRead('new',1)
        show('newcomer-behind')
        await sendRead('b',2)
        expect(show('last-incumbent-read').state,'a known roster change cannot prove every current recipient has read').not.toBe('read')
      }
      if(mode==='close-before-answer'){
        await close()
        await act(async()=>{second.resolve({a:2,b:2,new:1});await second.promise})
        await open(3)
        expect(show('next-first',true).state, 'do not carry an invalid full ring across close').not.toBe('read')
        await act(async()=>{third.resolve({a:2,b:2,new:1});await conversationOpened('user1',id)})
      }else{
        await act(async()=>{second.resolve({a:2,b:1,new:1});await second.promise})
        await vi.waitFor(()=>expect(framesOf(id).at(-1)!.memberReadSeqs.new).toBeDefined(),WAIT)
      }
      const done=show('answered')
      expect(done.rr.totalRecipients).toBe(3)
      expect(done.rr.readCount).toBe(2)
      expect(done.state).not.toBe('read')
    } finally {second.resolve({});third.resolve({});h.cleanup();readSeqs.mockReset()}
  })

  it('does not draw my send after a join as read by everybody while the reopen is pending', async()=>{
    const {deriveMessageSendState}=await import('@gugu/core/shared/ui/messageState')
    const {announceRosterChanges}=await import('../../../../apps/desktop/src/lib/rosterChanges')
    const id='after-join'
    list.rows=[{...chatA,id,kind:'group'}]
    messagesByChat={[id]:[{...msgA1,chat_id:id,seq:1}]}
    network.resolve()
    const answer=deferred<Record<string,number>>()
    let calls=0
    readSeqs.mockReset().mockImplementation(async (chatId): Promise<Record<string,number>>=>chatId!==id ? {} : ++calls===1 ? {a:1,b:1} : answer.promise)
    const h=await mount()
    const event=(name:string,body:unknown)=>act(async()=>{for(const receive of channelListeners.get('chat:'+id+'|*')!)receive(body,name)})
    const frame=()=>framesOf(id).at(-1)!
    const show=(_step:string)=>{
      const m=frame().messages.find(m=>m.id==='after')!
      const p=frame().memberReadSeqs, facts={agentIds:new Set<string>(),wakes:new Map()}
      const state=deriveMessageSendState(m,p,facts)
      return state
    }
    try{
      await act(async()=>{select(id)})
      await act(async()=>{await conversationOpened('user1',id)})
      rosterV.current=1
      await event('room',{kind:'roster',v:1})
      await act(async()=>{await vi.waitFor(()=>expect(calls).toBe(2),WAIT)})
      await act(async()=>{announceRosterChanges('user1',[{chatId:id,memberId:'new',left:false}])})
      await event('read',{user_id:'new',last_read_seq:1})
      await act(async()=>{await seed([message({id:'after',seq:2,chat_id:id,is_mine:true,sender_user_id:'user1',content:'written after join',to_user_ids:[]})])})
      await vi.waitFor(()=>expect(frame().messages.some(m=>m.id==='after')).toBe(true),WAIT)
      show('ingested')
      await event('read',{user_id:'a',last_read_seq:2})
      show('a')
      await event('read',{user_id:'b',last_read_seq:2})
      expect(show('b')).not.toBe('read')
      await act(async()=>{answer.resolve({a:1,b:1,new:1});await answer.promise})
      expect(show('answered')).not.toBe('read')
      expect(frame().memberReadSeqs).toEqual({a:2,b:2,new:1})
    }finally{answer.resolve({});h.cleanup();readSeqs.mockReset()}
  })

  it('does not draw an open answer from before a roster move heard while it was out', async () => {
    const { deriveMessageSendState, deriveReadReceipt } = await import('@gugu/core/shared/ui/messageState')
    const id = 'roster-before-answer'
    list.rows = [{ ...chatA, id, kind: 'group' }]
    messagesByChat = { [id]: [message({ id: 'mine2', chat_id: id, seq: 2, sender_user_id: 'user1', is_mine: true, content: 'two', to_user_ids: [] })] }
    network.resolve()
    const first = deferred<Record<string, number>>(), second = deferred<Record<string, number>>()
    let n = 0
    readSeqs.mockReset().mockImplementation(async chatId => chatId !== id ? {} : ++n === 1 ? first.promise : second.promise)
    const harness = await mount()
    const facts = { agentIds: new Set<string>(), wakes: new Map() }
    const now = () => {
      const frame = framesOf(id).at(-1)!
      const row = frame.messages.find(x => x.id === 'mine2')!
      return { painted: frame.memberReadSeqs, receipt: deriveReadReceipt(row, frame.memberReadSeqs, facts), sent: deriveMessageSendState(row, frame.memberReadSeqs, facts) }
    }
    const fire = (event: string, payload: unknown) => act(async () => { for (const receive of channelListeners.get('chat:' + id + '|*')!) receive(payload, event) })
    try {
      await act(async () => { select(id) })
      await vi.waitFor(() => expect(n).toBe(1), WAIT)
      // The roster moves (a newcomer joins) while the first open, asked before it, is out.
      rosterV.current = 1
      await fire('room', { kind: 'roster', v: 1 })
      // An old member reads before the old answer lands: that answer cannot be drawn as the room's.
      await fire('read', { user_id: 'b', last_read_seq: 2 })
      await act(async () => { first.resolve({ a: 2, b: 1 }); await first.promise })
      await vi.waitFor(() => expect(n).toBe(2), WAIT)
      await fire('read', { user_id: 'a', last_read_seq: 3 })
      for (const frame of framesOf(id)) expect(frame.memberReadSeqs).toEqual({})
      await act(async () => { second.resolve({ a: 2, b: 1, new: 1 }); await conversationOpened('user1', id) })
      expect(now().receipt).toMatchObject({ readCount: 2, totalRecipients: 3 })
      await fire('read', { user_id: 'new', last_read_seq: 2 })
      expect(now()).toMatchObject({ receipt: { readCount: 3, totalRecipients: 3 }, sent: 'read' })
    } finally { first.resolve({}); second.resolve({}); harness.cleanup(); readSeqs.mockReset() }
  })

  it('keeps the drawn reads through a leave and a join answered out of order', async () => {
    const { deriveMessageSendState, deriveReadReceipt } = await import('@gugu/core/shared/ui/messageState')
    const id = 'leave-then-join'
    list.rows = [{ ...chatA, id, kind: 'group' }]
    messagesByChat = { [id]: [message({ id: 'mine2', chat_id: id, seq: 2, sender_user_id: 'user1', is_mine: true, content: 'two', to_user_ids: [] })] }
    network.resolve()
    const second = deferred<Record<string, number>>(), third = deferred<Record<string, number>>()
    let n = 0
    readSeqs.mockReset().mockImplementation(async (chatId): Promise<Record<string, number>> => chatId !== id ? {} : ++n === 1 ? { a: 2, b: 1, d: 1 } : n === 2 ? second.promise : third.promise)
    const harness = await mount()
    const facts = { agentIds: new Set<string>(), wakes: new Map() }
    const ring = (frame: Frame) => {
      const row = frame.messages.find(x => x.id === 'mine2')!
      const receipt = deriveReadReceipt(row, frame.memberReadSeqs, facts)!
      return `${receipt.readCount}/${receipt.totalRecipients} ${deriveMessageSendState(row, frame.memberReadSeqs, facts)}`
    }
    const fire = (event: string, payload: unknown) => act(async () => { for (const receive of channelListeners.get('chat:' + id + '|*')!) receive(payload, event) })
    try {
      await act(async () => { select(id) })
      await act(async () => { await conversationOpened('user1', id) })
      // From the frame the first answer drew on: a frozen ring draws no new frame, so the last drawn one is counted too.
      const drawn = framesOf(id).length - 1
      // D leaves (v1) and its open goes out; C joins (v2) before that open answers; then B reads.
      rosterV.current = 1
      await fire('room', { kind: 'roster', v: 1 })
      await vi.waitFor(() => expect(n).toBe(2), WAIT)
      rosterV.current = 2
      await fire('room', { kind: 'roster', v: 2 })
      await fire('read', { user_id: 'b', last_read_seq: 2 })
      // The answer for v1 ({a, b}: as many people, not the same ones) is not drawn: the v0 reads stand.
      await act(async () => { second.resolve({ a: 2, b: 1 }); await second.promise })
      await vi.waitFor(() => expect(n).toBe(3), WAIT)
      for (const frame of framesOf(id).slice(drawn)) expect(ring(frame)).toMatch(/^1\/3 /)
      await act(async () => { third.resolve({ a: 2, b: 2, c: 1 }); await conversationOpened('user1', id) })
      expect(ring(framesOf(id).at(-1)!)).toMatch(/^2\/3 /)
      await fire('read', { user_id: 'c', last_read_seq: 2 })
      expect(ring(framesOf(id).at(-1)!)).toBe('3/3 read')
      for (const frame of framesOf(id).slice(drawn, -1)) expect(ring(frame)).not.toMatch(/ read$/)
    } finally { second.resolve({}); third.resolve({}); harness.cleanup(); readSeqs.mockReset() }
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
