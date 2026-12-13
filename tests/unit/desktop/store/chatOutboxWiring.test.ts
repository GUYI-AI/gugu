// @vitest-environment jsdom
import * as attachmentEndpoint from '../../../../apps/desktop/src/lib/attachmentsEndpoint'
import * as attachmentsApi from '@gugu/core/cloud/attachmentsApi'
import * as fileAccess from '../../../../apps/desktop/src/lib/fileAccess'
import { fileOnDisk } from '../../../../apps/desktop/src/lib/fileOnDisk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { upsertMessageById } from '@gugu/core/shared/ui/messageListModels'
import { orderMessages } from '@gugu/core/shared/ui/messageTimeline'
import { chatService } from '../../../../apps/desktop/src/lib/chat'
import { topicService } from '../../../../apps/desktop/src/lib/topics'
import { createMemoryLocalSyncDb } from '../../../../apps/desktop/src/lib/localSyncDb'
import { openImRepository, type AccountImRepository } from '../../../../apps/desktop/src/lib/imRepository'
import { createOutbox, type Outbox, type OutboxItem } from '../../../../apps/desktop/src/lib/outbox/core'
import { recordOf, type ChatSend } from '../../../../apps/desktop/src/store/chatOutbox'
import { fakeAccount, memoryStorage } from './chatOutboxHarness'
import {
  bindOutboxActions,
  createOutboxWiring,
  resolveOutboxRecipients,
  type OutboxWiringIo,
} from '../../../../apps/desktop/src/store/chatOutboxWiring'
import type { OutboxRecord } from '../../../../apps/desktop/src/lib/imRepository'
import { setLocalePreference } from '../../../../apps/desktop/src/i18n'
import { chat } from '../../../support/testHarness'
import { freshLink } from '../../../support/freshLink'
import { link } from '../../../../apps/desktop/src/lib/connection/link'
import { followingMessageId } from '@gugu/core/shared/turnAnnotations'
const logError = vi.hoisted(() => vi.fn())
vi.mock('../../../../apps/desktop/src/lib/log', () => ({ rendererLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: logError }) }))
vi.mock('../../../../apps/desktop/src/lib/loading/LoadingIndicator', () => ({ LoadingIndicator: () => null }))
const notices = vi.hoisted(() => {
  const visible = new Map<string | number, string>()
  let sequence = 0
  const show = vi.fn((title: string, options?: { id?: string }) => {
    const id = options?.id ?? ++sequence
    visible.set(id, title)
    return id
  })
  return { visible, show, dismiss: vi.fn((id: string | number) => { visible.delete(id) }) }
})
vi.mock('sonner', () => ({ toast: Object.assign(notices.show, {
  success: notices.show, error: notices.show, warning: notices.show, info: notices.show, dismiss: notices.dismiss,
}) }))
import { notify } from '../../../../apps/desktop/src/lib/notices'
vi.mock('../../../../apps/desktop/src/lib/widgetLabels', () => ({ widgetReferenceTexts: async () => new Map() }))
// A delivered send advances the read marker, whose write would go to the network: it failed late, inside a later test,
// and the failed write's probe request counted as that test's pull (CI: called 2 times). No test here is about reads.
vi.mock('../../../../apps/desktop/src/lib/readWriter', async (original) => ({ ...(await original<object>()), writeRead: async () => {} }))

function persistedMessage(id: string): MessageItem {
  return {
    id,
    chat_id: 'chat-1',
    sender_user_id: 'owner-1',
    to_user_ids: null,
    is_whisper: false,
    seq: 42,
    content: 'hello',
    content_type: 'text',
    reply_to_message_id: null,
    thread_root_id: null,
    is_thread_root: false,
    retracted_at: null,
    created_at: '2026-07-27T00:00:00.000Z',
    reactions: [],
    is_mine: true,
    delivered: false,
    delivery_status: null,
    local_send_state: null,
  }
}

function optimisticMessage(id: string): MessageItem {
  return {
    ...persistedMessage(id),
    seq: -1,
    local_send_state: 'sending',
  }
}

function wiringHarness(messageId: string, overrides: Partial<OutboxWiringIo> = {}) {
  let messages = [optimisticMessage(messageId)]
  let threadMessages: MessageItem[] = []
  const toast = vi.fn<OutboxWiringIo['toast']>((title, tier) => { notify({ title, tier }) })
  const sent = vi.fn<OutboxWiringIo['sent']>()
  // @@@4439 — store 摄入 chokepoint 的替身:按 id 归并进主线(跳号重验证语义属 store 侧,
  // 由 chatMessageWindow 的 seqJumpRepairCursor 纯函数测试钉住)。
  const appendMessage = vi.fn<OutboxWiringIo['appendMessage']>((message) => {
    messages = upsertMessageById(messages, message)
  })
  const repository = openImRepository('owner-1', {
    adapter: createMemoryLocalSyncDb(),
  })
  const io: OutboxWiringIo = {
    getImRepository: () => repository,
    user: () => ({ id: 'owner-1', nickname: 'Owner', avatarUrl: null }),
    identity: () => undefined,
    chats: () => [],
    chatShown: (id) => id === 'chat-1',
    activeThreadRootId: () => null,
    setMessagesAndCache: (updater) => { messages = updater(messages) },
    setThreadMessages: (updater) => {
      threadMessages = typeof updater === 'function' ? updater(threadMessages) : updater
    },
    sent,
    toast,
    appendMessage,
    ...overrides,
  }
  return {
    repository,
    wiring: createOutboxWiring(io),
    messages: () => messages,
    sent,
    toast,
    appendMessage,
  }
}

function enqueueInput(id: string) {
  return {
    id,
    chatId: 'chat-1',
    senderUserId: 'owner-1',
    content: 'hello',
    toUserIds: ['agent-1'],
    replyToMessageId: null,
    threadRootId: null,
    isThreadRoot: false,
    isWhisper: false,
  }
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

async function flushMicrotasks(rounds = 10): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve()
}

// The window's one outbox (lib/outbox `outbox()`), real, over memory, for the account the wiring sends as.
let box: Outbox
const outboxRows = () => (box.items() as OutboxItem<ChatSend>[]).map(recordOf)
beforeEach(() => {
  freshLink()
  box = createOutbox({ storage: memoryStorage(), account: fakeAccount('owner-1') })
  ;(globalThis as Record<string, unknown>).__GUGU_OUTBOX__ = box
})
afterEach(() => {
  box.dispose()
  delete (globalThis as Record<string, unknown>).__GUGU_OUTBOX__
  notices.visible.clear()
  setLocalePreference('zh-CN')
  logError.mockClear()
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('message-owned send failure notices', () => {
  it.each(['direct-peer', 'group-agent'])('retires the exact offscreen failure after retry succeeds (%s)', async recipient => {
    vi.useFakeTimers()
    const row = persistedMessage(`retry-${recipient}`)
    const send = vi.spyOn(chatService, 'sendMessage').mockRejectedValue(new Error('offline'))
    const h = wiringHarness(row.id, { chatShown: () => false })
    await h.wiring.enqueue({ ...enqueueInput(row.id), toUserIds: [recipient] })
    await vi.advanceTimersByTimeAsync(25_000)
    expect(h.messages()[0]).toMatchObject({ id: row.id, local_send_state: 'failed' })
    expect(notices.visible.size).toBe(1)
    send.mockResolvedValue(row)
    h.wiring.retrySend(row.id)
    await vi.advanceTimersByTimeAsync(100)
    // The acknowledgement settles the row after its message-store write lands.
    await vi.waitFor(() => expect(h.messages()[0]).toMatchObject({ id: row.id, seq: 42, local_send_state: null }))
    expect(notices.visible.size, 'the acknowledged message still has its old failure notice').toBe(0)
    h.wiring.dispose()
  })

  // #2565: a chat block on the task page shows its conversation without selecting it; the row is in front of the user.
  it('a failure in a conversation that is shown stays on its own row, with no notice to go back there', async () => {
    vi.useFakeTimers()
    vi.spyOn(chatService, 'sendMessage').mockRejectedValue(new Error('offline'))
    const h = wiringHarness('shown', { chatShown: (id) => id === 'chat-1' })
    await h.wiring.enqueue(enqueueInput('shown'))
    await vi.advanceTimersByTimeAsync(25_000)
    expect(h.messages()[0]).toMatchObject({ id: 'shown', local_send_state: 'failed' })
    expect(notices.visible.size).toBe(0)
    h.wiring.dispose()
  })

  it('a thread reply counts as shown only while its thread is open in the shown conversation', async () => {
    vi.useFakeTimers()
    vi.spyOn(chatService, 'sendMessage').mockRejectedValue(new Error('offline'))
    let openThread: string | null = 'root-other'
    const h = wiringHarness('reply', { chatShown: () => true, activeThreadRootId: (chatId) => chatId === 'chat-1' ? openThread : null })
    await h.wiring.enqueue({ ...enqueueInput('reply'), threadRootId: 'root-1' })
    await vi.advanceTimersByTimeAsync(25_000)
    expect(notices.visible.size, 'another thread is open: the failed reply is out of sight').toBe(1)
    openThread = 'root-1'
    await h.wiring.enqueue({ ...enqueueInput('reply-2'), threadRootId: 'root-1' })
    await vi.advanceTimersByTimeAsync(25_000)
    expect(notices.visible.size, 'its thread is open: the row says it').toBe(1)
    h.wiring.dispose()
  })

  it('updates a failed retry without duplicating the notice or clearing another message failure', async () => {
    vi.useFakeTimers()
    const send = vi.spyOn(chatService, 'sendMessage').mockRejectedValue(new Error('offline'))
    const h = wiringHarness('first', { chatShown: () => false })
    await h.wiring.enqueue(enqueueInput('first'))
    await h.wiring.enqueue(enqueueInput('second'))
    await vi.advanceTimersByTimeAsync(50_000)
    expect(notices.visible.size).toBe(2)
    h.wiring.retrySend('first')
    await vi.advanceTimersByTimeAsync(25_000)
    expect(notices.visible.size, 'the failed retry stacked another unowned notice').toBe(2)
    send.mockResolvedValue(persistedMessage('first'))
    h.wiring.retrySend('first')
    await vi.advanceTimersByTimeAsync(100)
    await vi.waitFor(() => expect(notices.visible.size, 'success must retire only the matching message').toBe(1))
    h.wiring.dispose()
  })
})

it('queues the source and explicit recipients through the existing topic service', async () => {
  const sourceMessageId = 'topic-source'
  const created = { chat_id: 'created-topic', public_id: null, name: 'Source contract',
    source_chat_id: 'chat-1', source_message_id: sourceMessageId, creator_user_id: 'owner-1' }
  const create = vi.spyOn(topicService, 'createTopic').mockResolvedValue(created)
  const send = vi.spyOn(chatService, 'sendMessage').mockRejectedValue(new Error('Topics must use create_topic'))
  const f = wiringHarness(sourceMessageId)
  try {
    const actions = bindOutboxActions({ current: f.wiring }, 'owner-1')
    expect(await actions.createTopic({ sourceChatId: 'chat-1', sourceMessageId, name: 'Source contract', memberUserIds: ['explicit-peer'] }))
      .toEqual(created)
    expect(create).toHaveBeenCalledExactlyOnceWith({ sourceChatId: 'chat-1', sourceMessageId,
      name: 'Source contract', memberUserIds: ['explicit-peer'], topicId: expect.any(String) })
    expect(send).not.toHaveBeenCalled()
    expect(box.items().filter((item) => item.kind === 'chatMessage')).toEqual([]) // the read position a send advances is its own write
  } finally {
    f.wiring.dispose()
    const repository = await f.repository
    repository.close()
  }
})

describe('committed outbound reconciliation', () => {
  it('stale restoreAndWatch after dispose never reacquires the repository', async () => {
    const getImRepository = vi.fn(async () => openImRepository('owner-1', {
      adapter: createMemoryLocalSyncDb(),
    }))
    const io: OutboxWiringIo = {
      getImRepository,
      user: () => ({ id: 'owner-1', nickname: 'Owner', avatarUrl: null }),
      identity: () => undefined,
      chats: () => [], chatShown: () => false, activeThreadRootId: () => null,
      setMessagesAndCache: () => {}, setThreadMessages: () => {}, sent: () => {},
      toast: () => {},
      appendMessage: () => {},
    }
    const wiring = createOutboxWiring(io)

    wiring.dispose()
    const stop = wiring.restoreAndWatch()
    await flushMicrotasks()
    stop()

    expect(getImRepository).not.toHaveBeenCalled()
  })

  it('rejects if dispose wins before repository acquisition instead of acknowledging an absent row', async () => {
    const repositoryReady = deferred<AccountImRepository>()
    const repository = await openImRepository('owner-1', {
      adapter: createMemoryLocalSyncDb(),
    })
    const io: OutboxWiringIo = {
      getImRepository: () => repositoryReady.promise,
      user: () => ({ id: 'owner-1', nickname: 'Owner', avatarUrl: null }),
      identity: () => undefined,
      chats: () => [], chatShown: () => false, activeThreadRootId: () => null,
      setMessagesAndCache: () => {}, setThreadMessages: () => {}, sent: () => {},
      toast: () => {},
      appendMessage: () => {},
    }
    const wiring = createOutboxWiring(io)
    const enqueue = wiring.enqueue(enqueueInput('11111111-1111-4111-8111-111111111111'))

    wiring.dispose()
    repositoryReady.resolve(repository)

    await expect(enqueue).rejects.toThrow(/disposed before durable enqueue/i)
    expect(box.items().filter((item) => item.kind === 'chatMessage')).toEqual([]) // the read position a send advances is its own write
  })

  it('commits the RPC row directly without a getMessageById round trip', async () => {
    const row = persistedMessage('message-4')
    vi.spyOn(chatService, 'sendMessage').mockResolvedValue(row)
    vi.spyOn(chatService, 'getMessageById')
    const harness = wiringHarness(row.id)

    await harness.wiring.enqueue(enqueueInput(row.id))
    await flushMicrotasks()

    await vi.waitFor(() => {
      expect(harness.messages()[0]).toMatchObject({ id: row.id, seq: 42, local_send_state: null })
    })
    expect(chatService.sendMessage).toHaveBeenCalledTimes(1)
    expect(chatService.getMessageById).not.toHaveBeenCalled()
    expect(harness.messages()).toHaveLength(1)
    expect(harness.toast).not.toHaveBeenCalled()
  })

  // @@@4439 — 权威 row 必须经 store 的单行摄入 chokepoint(appendMessage)落窗,那里承载跳号重验证;
  // 若 wiring 绕开它直接 setMessagesAndCache,交错落库的入站行会沉到增量游标下方、三路取数全部漏掉。
  it('routes the authoritative ack row through the store ingestion chokepoint (#4439)', async () => {
    const row = persistedMessage('message-5') // 权威 seq=42
    vi.spyOn(chatService, 'sendMessage').mockResolvedValue(row)
    const harness = wiringHarness(row.id)

    await harness.wiring.enqueue(enqueueInput(row.id))
    await vi.waitFor(() => {
      expect(harness.appendMessage).toHaveBeenCalledWith(row)
    })
    expect(harness.appendMessage).toHaveBeenCalledTimes(1)
    // #1884 — 水位推进不等重验证:appendMessage(同步返回)之后同一 tick 就推进。
    await vi.waitFor(() => {
      expect(harness.messages().find((m) => m.id === row.id)).toMatchObject({ seq: 42 })
    })
  })

  it('a taken send goes to the list as the server took it, references and all', async () => {
    const row = persistedMessage('reference-preview')
    row.content = 'gugu-widget://private\n\ngugu-chat://11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222'
    vi.spyOn(chatService, 'sendMessage').mockResolvedValue(row)
    const harness = wiringHarness(row.id)
    await harness.wiring.enqueue({ ...enqueueInput(row.id), content: row.content })
    // Its line in the list is the row the server took, words and all (@@@mine-sent in the list's own tests).
    await vi.waitFor(() => expect(harness.sent).toHaveBeenCalledExactlyOnceWith(row))
    expect(harness.messages()[0]?.content).toBe(row.content)
  })
})

describe('投递前置:乐观行先上屏,就绪/对端解析在投递阶段 (C1/C2)', () => {
  it('C2 私聊对端未就绪:enqueue 不等对端解析,投递时解析并按对端投递', async () => {
    const row = persistedMessage('message-c2')
    const peer = deferred<string | null>()
    vi.spyOn(chatService, 'getDmPeerUserId').mockReturnValue(peer.promise)
    const send = vi.spyOn(chatService, 'sendMessage').mockResolvedValue(row)
    const harness = wiringHarness(row.id)

    await harness.wiring.enqueue({ ...enqueueInput(row.id), toUserIds: null, resolveDmPeer: true })
    // enqueue 已返回、乐观行在屏上「发送中」,对端解析还在路上,没有投出去
    expect(harness.messages()[0]).toMatchObject({ id: row.id, local_send_state: 'sending' })
    await vi.waitFor(() => expect(chatService.getDmPeerUserId).toHaveBeenCalledWith('chat-1', 'owner-1'))
    expect(send).not.toHaveBeenCalled()

    peer.resolve('agent-9')
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expect(send.mock.calls[0]![5]).toMatchObject({ toUserIds: ['agent-9'] })
    await vi.waitFor(() => expect(harness.messages()[0]).toMatchObject({ seq: 42, local_send_state: null }))
  })

  it('C2 对端解析不到 → 气泡变「未送达」,消息从未以 null 收件人投出', async () => {
    vi.useFakeTimers()
    vi.spyOn(chatService, 'getDmPeerUserId').mockResolvedValue(null)
    const send = vi.spyOn(chatService, 'sendMessage')
    const harness = wiringHarness('message-c2-missing')

    await harness.wiring.enqueue({ ...enqueueInput('message-c2-missing'), toUserIds: null, resolveDmPeer: true })
    await vi.advanceTimersByTimeAsync(25_000)

    expect(send).not.toHaveBeenCalled()
    expect(harness.messages()[0]).toMatchObject({ id: 'message-c2-missing', local_send_state: 'failed' })
  })

  it('C1 投递前置在投递前跑、不挡乐观行;前置失败 → 未送达,手动重试再跑一次前置', async () => {
    vi.useFakeTimers()
    const row = persistedMessage('message-c1')
    const send = vi.spyOn(chatService, 'sendMessage').mockResolvedValue(row)
    let ready = false
    const beforeDeliver = vi.fn(async () => { if (!ready) throw new Error('session not ready') })
    const harness = wiringHarness(row.id)

    await harness.wiring.enqueue({ ...enqueueInput(row.id), beforeDeliver })
    expect(harness.messages()[0]).toMatchObject({ id: row.id, local_send_state: 'sending' })
    await vi.advanceTimersByTimeAsync(25_000)
    expect(beforeDeliver).toHaveBeenCalledTimes(4) // 首发加 3 次重试,每次先过前置
    expect(send).not.toHaveBeenCalled()
    expect(harness.messages()[0]).toMatchObject({ local_send_state: 'failed', local_send_error: 'session not ready' })
    expect(harness.toast).not.toHaveBeenCalled()
    expect(logError).toHaveBeenCalledTimes(1)
    expect(logError).toHaveBeenCalledWith(expect.objectContaining({ error: 'session not ready' }), 'message send failed')

    ready = true
    harness.wiring.retrySend(row.id)
    await vi.advanceTimersByTimeAsync(100)
    expect(beforeDeliver).toHaveBeenCalledTimes(5)
    expect(send).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(harness.messages()[0]).toMatchObject({ seq: 42, local_send_state: null }))
  })

  it.each(['zh-CN', 'en-US'] as const)('names the original conversation in an off-screen failure (%s)', async (locale) => {
    setLocalePreference(locale)
    vi.useFakeTimers()
    const harness = wiringHarness('offscreen', {
      chatShown: () => false,
      chats: () => [chat({ id: 'chat-1', kind: 'group', name: 'Research files', alias: '论文附件' })],
    })
    await harness.wiring.enqueue({ ...enqueueInput('offscreen'), beforeDeliver: async () => { throw new Error('private transport error') } })
    await vi.advanceTimersByTimeAsync(25_000)
    expect([...notices.visible.values()]).toEqual([locale === 'zh-CN'
      ? '「论文附件」中的消息未送达，回到该对话可重试或丢弃'
      : 'A message in “论文附件” was not delivered. Return to that conversation to retry or discard it.'])
    harness.wiring.dispose()
  })

  it.each([
    { row: chat({ id: 'chat-1', kind: 'dm', peer_user_id: 'peer', peer_alias: '小林' }), name: '小林' },
    { row: chat({ id: 'chat-1', kind: 'dm', peer_user_id: 'peer' }), name: 'Lin' },
    { row: chat({ id: 'chat-1', kind: 'topic', name: '附件讨论' }), name: '附件讨论' },
    { row: null, name: '会话 chat-1' },
  ])('resolves the off-screen target as $name', async ({ row, name }) => {
    setLocalePreference('zh-CN')
    vi.useFakeTimers()
    const harness = wiringHarness('target-name', {
      chatShown: () => false,
      chats: () => row ? [row] : [],
      identity: () => ({ type: 'human', display_name: 'Lin', avatar: null }),
    })
    await harness.wiring.enqueue({ ...enqueueInput('target-name'), beforeDeliver: async () => { throw new Error('failed') } })
    await vi.advanceTimersByTimeAsync(25_000)
    expect([...notices.visible.values()]).toEqual([`「${name}」中的消息未送达，回到该对话可重试或丢弃`])
    harness.wiring.dispose()
  })
})

describe('resolveOutboxRecipients (C2)', () => {
  const base = {
    clientMessageId: 'm', chatId: 'chat-1', senderUserId: 'owner-1', state: 'pending', attempts: 0, lastError: null,
    enqueuedAt: '2026-09-23T00:00:00.000Z', updatedAt: '2026-09-23T00:00:00.000Z',
    payload: { content: 'x', contentType: 'text', toUserIds: null, replyToMessageId: null, threadRootId: null, isThreadRoot: false, isWhisper: false },
  } satisfies OutboxRecord
  it('不需要解析的记录原样返回(同一引用 ⇒ outbox 不重复落盘)', async () => {
    const lookup = vi.fn()
    expect(await resolveOutboxRecipients(base, lookup)).toBe(base)
    const explicit = { ...base, payload: { ...base.payload, toUserIds: ['a'], resolveDmPeer: true } }
    expect(await resolveOutboxRecipients(explicit, lookup)).toBe(explicit)
    expect(lookup).not.toHaveBeenCalled()
  })
  it('解析成功写回 toUserIds 并清掉标记;查询失败原样抛出(不吞成「收件人不可用」)', async () => {
    const pending = { ...base, payload: { ...base.payload, resolveDmPeer: true } }
    const resolved = await resolveOutboxRecipients(pending, async () => 'peer-1')
    expect(resolved.payload).toMatchObject({ toUserIds: ['peer-1'], resolveDmPeer: false })
    await expect(resolveOutboxRecipients(pending, async () => { throw new Error('network down') })).rejects.toThrow('network down')
  })
})

const endpoint = { supabaseUrl: 'https://db.test', anonKey: 'anon', token: 'token' }
const nativeCommit = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ message_id: id, chat_id: 'chat-1', sender_user_id: 'owner-1', file_name: name, to_user_ids: [], ...extra })

it('confirms a native send whose file is gone (a restart) by reading its message back, never publishing again', async () => {
  const f = wiringHarness('native-restart')
  const persisted = { ...persistedMessage('native-restart'), content_type: 'attachment' as const }
  const read = vi.spyOn(chatService, 'getMessageById').mockResolvedValue(persisted)
  const publish = vi.spyOn(attachmentEndpoint, 'commitPreparedChatAttachment')
  const now = new Date().toISOString()
  // What a previous run left: the row committed for native publication, its File gone with that run.
  await f.wiring.outbox.enqueue({ clientMessageId: persisted.id, chatId: 'chat-1', senderUserId: 'owner-1',
    payload: { content: 'native.txt', contentType: 'attachment', toUserIds: [], replyToMessageId: null, threadRootId: null, isThreadRoot: false, isWhisper: false },
    operation: { kind: 'nativeAttachment', commit: nativeCommit(persisted.id, 'native.txt') },
    state: 'pending', attempts: 0, lastError: null, enqueuedAt: now, updatedAt: now })
  await vi.waitFor(() => expect(f.appendMessage).toHaveBeenCalledWith(expect.objectContaining({ id: persisted.id, seq: 42 })))
  expect(read).toHaveBeenCalledWith(persisted.id, 'owner-1')
  expect(publish).not.toHaveBeenCalled()
  expect(box.items().filter((item) => item.kind === 'chatMessage')).toEqual([]) // the read position a send advances is its own write
  f.wiring.dispose()
})

it('publishes a native send again from its disk path after a restart when its message was never committed', async () => {
  const f = wiringHarness('native-resume')
  const persisted = { ...persistedMessage('native-resume'), content_type: 'attachment' as const }
  vi.spyOn(chatService, 'getMessageById').mockResolvedValue(null)
  const committed = vi.spyOn(attachmentEndpoint, 'commitPreparedChatAttachment')
  const publish = vi.spyOn(attachmentEndpoint, 'publishDiskFile').mockResolvedValue(persisted as unknown as Record<string, unknown>)
  const onDisk = { name: 'native.txt', path: '/Users/someone/native.txt', size: 5, contentType: 'text/plain' }
  const now = new Date().toISOString()
  // What a previous run left: queued for native publication, its File gone with that run, its disk path kept.
  await f.wiring.outbox.enqueue({ clientMessageId: persisted.id, chatId: 'chat-1', senderUserId: 'owner-1',
    payload: { content: 'native.txt', contentType: 'attachment', toUserIds: [], replyToMessageId: null, threadRootId: null, isThreadRoot: false, isWhisper: false },
    operation: { kind: 'nativeAttachment', commit: nativeCommit(persisted.id, 'native.txt'), file: onDisk },
    state: 'pending', attempts: 0, lastError: null, enqueuedAt: now, updatedAt: now })
  await vi.waitFor(() => expect(f.appendMessage).toHaveBeenCalledWith(expect.objectContaining({ id: persisted.id, seq: 42 })))
  expect(publish).toHaveBeenCalledWith(onDisk, nativeCommit(persisted.id, 'native.txt'))
  expect(committed).not.toHaveBeenCalled()
  f.wiring.dispose()
})

it('keeps where a kept file is on disk with its queued send, never its bytes', async () => {
  const f = wiringHarness('native-path')
  vi.spyOn(attachmentEndpoint, 'commitPreparedChatAttachment').mockReturnValue(new Promise(() => {}))
  vi.spyOn(attachmentEndpoint, 'attachmentsEndpoint').mockResolvedValue(endpoint)
  const native = { ...optimisticMessage('native-path'), content_type: 'attachment' as const }
  await f.wiring.stageAttachment(native)
  await f.wiring.commitAttachment(native, { local: fileOnDisk(new File(['bytes'], 'kept.txt', { type: 'text/plain' }), '/Users/someone/kept.txt') }, nativeCommit(native.id, 'kept.txt'))
  expect(box.get<ChatSend>('native-path')?.payload.operation).toEqual({ kind: 'nativeAttachment', commit: nativeCommit(native.id, 'kept.txt'),
    file: { name: 'kept.txt', path: '/Users/someone/kept.txt', size: 5, contentType: 'text/plain' }, committedAt: expect.any(String) })
  f.wiring.dispose()
})

it('a file sent into a topic is recorded, once its message is confirmed, in the folder of the chat it came from; an unlisted chat records nothing', async () => {
  const recorded = vi.spyOn(fileAccess, 'recordSentFile').mockResolvedValue()
  vi.spyOn(attachmentEndpoint, 'attachmentsEndpoint').mockResolvedValue(endpoint)
  vi.spyOn(attachmentsApi, 'sendAttachments').mockImplementation(async (_endpoint, _route, files) =>
    files.map(args => ({ ...persistedMessage(args.message_id), chat_id: (args as unknown as { chat_id: string }).chat_id, content_type: 'attachment', file_item_id: 'item-1' })))
  const sha256 = 'ab'.repeat(32)
  const send = async (id: string, chats: OutboxWiringIo['chats']) => {
    const f = wiringHarness(id, { chats })
    const now = new Date().toISOString()
    await f.wiring.outbox.enqueue({ clientMessageId: id, chatId: 'topic-1', senderUserId: 'owner-1',
      payload: { content: 'a.txt', contentType: 'attachment', toUserIds: [], replyToMessageId: null, threadRootId: null, isThreadRoot: false, isWhisper: false },
      operation: { kind: 'attachment', commit: { ...nativeCommit(id, 'a.txt'), chat_id: 'topic-1', staging_key: 'staged', sha256, size_bytes: 5 } },
      state: 'pending', attempts: 0, lastError: null, enqueuedAt: now, updatedAt: now })
    await vi.waitFor(() => expect(f.appendMessage).toHaveBeenCalledWith(expect.objectContaining({ id, seq: 42 })))
    f.wiring.dispose()
  }
  await send('topic-file', () => [chat({ id: 'topic-1', kind: 'topic', name: 'Topic', source_chat_id: 'chat-1' })])
  await vi.waitFor(() => expect(recorded).toHaveBeenCalledOnce())
  expect(recorded).toHaveBeenCalledWith(expect.objectContaining({ item_id: 'item-1', chat_id: 'chat-1', sha256, size_bytes: 5 }))
  await send('unlisted-file', () => [])
  await flushMicrotasks(10)
  expect(recorded).toHaveBeenCalledOnce()
})

it('publishes a native file in its chat lane with no request deadline; what was sent after it waits for it', async () => {
  vi.useFakeTimers()
  const f = wiringHarness('native-slow')
  const publication = deferred<Record<string, unknown>>()
  const publish = vi.spyOn(attachmentEndpoint, 'commitPreparedChatAttachment').mockReturnValue(publication.promise)
  vi.spyOn(attachmentEndpoint, 'attachmentsEndpoint').mockResolvedValue(endpoint)
  const send = vi.spyOn(chatService, 'sendMessage').mockImplementation(async (_chat, _sender, _content, id) => persistedMessage(id!))
  const native = { ...optimisticMessage('native-slow'), content_type: 'attachment' as const }
  await f.wiring.stageAttachment(native)
  await f.wiring.commitAttachment(native, { local: new File(['bytes'], 'large.txt') }, nativeCommit(native.id, 'large.txt'))
  await f.wiring.enqueue(enqueueInput('later-text'))
  await vi.advanceTimersByTimeAsync(60_000) // far past the 20 s request deadline: a native publication hashes the file first
  expect(publish).toHaveBeenCalledOnce()
  expect(send, 'later text keeps its place behind the file').not.toHaveBeenCalled()
  expect(box.get('native-slow')?.state).toBe('sending')
  publication.resolve({ ...persistedMessage(native.id), content_type: 'attachment' })
  await vi.advanceTimersByTimeAsync(10)
  // The acknowledgement settles the row after its message-store write lands.
  await vi.waitFor(() => expect(f.messages().find(row => row.id === native.id)?.seq).toBe(42))
  expect(send).toHaveBeenCalledOnce()
  await vi.waitFor(() => expect(box.items().filter((item) => item.kind === 'chatMessage')).toEqual([])) // the read position a send advances is its own write
  f.wiring.dispose()
})

it('does not publish a native reply discarded while its source is still uploading', async () => {
  const f = wiringHarness('native-waiting')
  const publish = vi.spyOn(attachmentEndpoint, 'commitPreparedChatAttachment')
  const source = { ...optimisticMessage('uploading-source'), content_type: 'attachment' as const }
  const native = { ...optimisticMessage('native-waiting'), reply_to_message_id: source.id, content_type: 'attachment' as const }
  await f.wiring.stageAttachment(source)
  await f.wiring.stageAttachment(native)
  await f.wiring.commitAttachment(native, { local: new File(['bytes'], 'reply.txt') }, nativeCommit(native.id, 'reply.txt', { reply_to_message_id: source.id }))
  await flushMicrotasks(30)
  expect(publish).not.toHaveBeenCalled()
  await f.wiring.outbox.discard(native.id)
  await flushMicrotasks(30)
  expect(publish).not.toHaveBeenCalled()
  expect(outboxRows().map(row => row.clientMessageId)).toEqual([source.id])
  f.wiring.dispose()
})

it('sends a failed row again when the backend recovers, not while it kept answering', async () => {
  vi.useFakeTimers()
  const f = wiringHarness('outage-row')
  const send = vi.spyOn(chatService, 'sendMessage').mockRejectedValue(new Error('Failed to fetch'))
  await f.wiring.enqueue(enqueueInput('outage-row'))
  await vi.advanceTimersByTimeAsync(25_000)
  expect(f.messages()[0]).toMatchObject({ id: 'outage-row', local_send_state: 'failed' })
  expect(send).toHaveBeenCalledTimes(4)
  send.mockImplementation(async (_chat, _sender, _content, id) => persistedMessage(id!))
  link.request()('answered') // the backend kept answering: not a return, no resend loop
  await vi.advanceTimersByTimeAsync(10)
  expect(send).toHaveBeenCalledTimes(4)
  link.os(false)
  link.os(true)
  await vi.advanceTimersByTimeAsync(10)
  expect(send).toHaveBeenCalledTimes(5)
  await vi.waitFor(() => expect(box.items().filter((item) => item.kind === 'chatMessage')).toEqual([])) // the read position a send advances is its own write
  f.wiring.dispose()
})

it('a failed upload whose bytes this run holds is resent from its own row; after a reload the file must be selected again', async () => {
  const f = wiringHarness('upload-1')
  const row = { ...optimisticMessage('upload-1'), content_type: 'attachment' as const }
  await f.wiring.stageAttachment(row)
  const retry = vi.fn()
  await f.wiring.failAttachmentUpload('upload-1', new Error('network lost'), '发送未完成，请稍后重新发送', retry)
  expect(f.messages().find(m => m.id === 'upload-1')).toMatchObject({ local_send_state: 'failed', local_send_error: '发送未完成，请稍后重新发送', local_send_retryable: true })
  f.wiring.retrySend('upload-1')
  await vi.waitFor(() => expect(retry).toHaveBeenCalledOnce())
  expect(f.messages().find(m => m.id === 'upload-1')?.local_send_state).toBe('sending')
  expect(outboxRows()).toEqual([expect.objectContaining({ clientMessageId: 'upload-1', state: 'uploading', lastError: null })])
  f.wiring.retrySend('upload-1')
  await flushMicrotasks(30)
  expect(retry, 'an upload already going again is not started twice').toHaveBeenCalledOnce()
  await f.wiring.failAttachmentUpload('upload-1', new Error('network lost'), '发送未完成，请稍后重新发送', retry)
  f.wiring.dispose()
  let restored: MessageItem[] = []
  const g = createOutboxWiring({ getImRepository: () => f.repository, user: () => ({ id: 'owner-1', nickname: 'Owner', avatarUrl: null }), identity: () => undefined, chats: () => [],
    chatShown: (id) => id === 'chat-1', activeThreadRootId: () => null, setMessagesAndCache: (updater) => { restored = updater(restored) }, setThreadMessages: () => {},
    sent: f.sent, toast: f.toast, appendMessage: f.appendMessage })
  g.restoreAndWatch()
  await vi.waitFor(() => expect(restored.find(m => m.id === 'upload-1')).toMatchObject({ local_send_state: 'failed', local_send_retryable: false, local_send_error: '上传已中断，请重新选择文件。' }))
  g.dispose()
})
it('text sent with a file is delivered after that file, never before it', async () => {
  const f = wiringHarness('file-1')
  const publication = deferred<Record<string, unknown>>()
  vi.spyOn(attachmentEndpoint, 'commitPreparedChatAttachment').mockReturnValue(publication.promise)
  vi.spyOn(attachmentEndpoint, 'attachmentsEndpoint').mockResolvedValue(endpoint)
  const send = vi.spyOn(chatService, 'sendMessage').mockImplementation(async (_chat, _sender, _content, id) => persistedMessage(id!))
  const file = { ...optimisticMessage('file-1'), content_type: 'attachment' as const }
  await f.wiring.stageAttachment(file)
  await f.wiring.enqueue({ ...enqueueInput('caption-text'), dependsOn: 'file-1' })
  expect(outboxRows()).toContainEqual(expect.objectContaining({ clientMessageId: 'caption-text', dependsOn: 'file-1' }))
  await flushMicrotasks(30)
  expect(send).not.toHaveBeenCalled()
  await f.wiring.commitAttachment(file, { local: new File(['bytes'], 'notes.txt') }, nativeCommit(file.id, 'notes.txt'))
  await flushMicrotasks(30)
  expect(send, 'the text waits while its file is still being published').not.toHaveBeenCalled()
  publication.resolve({ ...persistedMessage(file.id), content_type: 'attachment' })
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
  expect(send.mock.calls[0][3]).toBe('caption-text')
  f.wiring.dispose()
})
it('a native publication that keeps failing is shown failed and resent from its row while this run holds the file', async () => {
  vi.useFakeTimers()
  const f = wiringHarness('native-refused')
  const publish = vi.spyOn(attachmentEndpoint, 'commitPreparedChatAttachment').mockRejectedValue(new Error('file host unavailable'))
  vi.spyOn(attachmentEndpoint, 'attachmentsEndpoint').mockResolvedValue(endpoint)
  vi.spyOn(chatService, 'getMessageById').mockResolvedValue(null)
  const native = { ...optimisticMessage('native-refused'), content_type: 'attachment' as const }
  await f.wiring.stageAttachment(native)
  await f.wiring.commitAttachment(native, { local: new File(['bytes'], 'plan.txt') }, nativeCommit(native.id, 'plan.txt'))
  await vi.advanceTimersByTimeAsync(25_000)
  expect(f.messages().find(m => m.id === native.id)).toMatchObject({ local_send_state: 'failed', local_send_retryable: true })
  expect(publish).toHaveBeenCalledTimes(4)
  publish.mockResolvedValue({ ...persistedMessage(native.id), content_type: 'attachment' })
  f.wiring.retrySend(native.id)
  await vi.advanceTimersByTimeAsync(10)
  expect(publish).toHaveBeenCalledTimes(5)
  await vi.waitFor(() => expect(f.messages().find(m => m.id === native.id)?.seq).toBe(42))
  f.wiring.dispose()
})

it('keeps a refused nonfriend DM failed and puts its cause in the existing offscreen notice', async () => {
  setLocalePreference('zh-CN')
  vi.useFakeTimers()
  vi.spyOn(chatService, 'sendMessage').mockRejectedValue(new Error('dm_friendship_required'))
  const h = wiringHarness('not-friends', { chatShown: () => false })
  await h.wiring.enqueue({ ...enqueueInput('not-friends'), toUserIds: ['human-peer'] })
  await vi.advanceTimersByTimeAsync(25_000)
  expect(h.messages()[0]).toMatchObject({ id: 'not-friends', local_send_state: 'failed', local_send_error: 'dm_friendship_required', seq: -1 })
  expect(notices.visible.size).toBe(1)
  expect(notices.show).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ description: '请先添加对方为好友，再发送消息。' }))
  h.wiring.dispose()
})

// gugu#4903 A send of several files is written in one request: its first row waits while a sibling is still being
// prepared, then all go together, so a reader receives the send at once instead of redrawing it per row.
it('the files of one send are committed together, once every one of them is ready', async () => {
  vi.spyOn(attachmentEndpoint, 'attachmentsEndpoint').mockResolvedValue(endpoint)
  const committed = vi.spyOn(attachmentsApi, 'sendAttachments').mockImplementation(async (_endpoint, _route, files) =>
    files.map(args => ({ ...persistedMessage(args.message_id), content_type: 'attachment', file_item_id: `item-${args.message_id}` })))
  const ids = ['send-a', 'send-b', 'send-c']
  const f = wiringHarness(ids[0]!)
  const rows = ids.map(id => ({ ...optimisticMessage(id), content_type: 'attachment' as const, send_group_id: 'send-1', send_group_size: 3 }))
  for (const row of rows) await f.wiring.stageAttachment(row)
  for (const [index, row] of rows.entries()) {
    await f.wiring.commitAttachment(row, { staging_key: `staged-${index}`, sha256: 'ab'.repeat(32), size_bytes: 5 }, nativeCommit(row.id, `${row.id}.png`, { send_group_id: 'send-1', send_group_size: 3 }))
    // Nothing goes while a file of the send is still being prepared.
    if (index < rows.length - 1) expect(committed).not.toHaveBeenCalled()
  }
  await vi.waitFor(() => { for (const id of ids) expect(f.appendMessage).toHaveBeenCalledWith(expect.objectContaining({ id, seq: 42 })) })
  expect(committed).toHaveBeenCalledOnce()
  expect(committed.mock.calls[0]![2].map(args => args.message_id)).toEqual(ids)
  f.wiring.dispose()
})

// Read-only is decided when the message is sent: the flag is part of the durable commit, so a send that has to be made
// again (a restart, a retry) still makes the file read-only.
it('a file sent read-only keeps read_only in its durable commit and sends it with the commit', async () => {
  vi.spyOn(attachmentEndpoint, 'attachmentsEndpoint').mockResolvedValue(endpoint)
  let answer!: () => void
  const committed = vi.spyOn(attachmentsApi, 'sendAttachments').mockImplementation(async (_endpoint, _route, files) => {
    await new Promise<void>((resolve) => { answer = resolve })
    return files.map(args => ({ ...persistedMessage(args.message_id), content_type: 'attachment', file_item_id: 'item-read-only' }))
  })
  const f = wiringHarness('read-only-1')
  const row = { ...optimisticMessage('read-only-1'), content_type: 'attachment' as const }
  await f.wiring.stageAttachment(row)
  await f.wiring.commitAttachment(row, { staging_key: 'staged', sha256: 'ab'.repeat(32), size_bytes: 5 }, nativeCommit('read-only-1', 'deck.pdf', { read_only: true }))
  await vi.waitFor(() => expect(committed).toHaveBeenCalledOnce())
  expect(committed.mock.calls[0]![1]).toBe('commit')
  expect(committed.mock.calls[0]![2]).toEqual([expect.objectContaining({ message_id: 'read-only-1', staging_key: 'staged', read_only: true })])
  expect(outboxRows()).toEqual([expect.objectContaining({ clientMessageId: 'read-only-1',
    operation: { kind: 'attachment', commit: expect.objectContaining({ staging_key: 'staged', read_only: true }), committedAt: expect.any(String) } })])
  answer()
  await vi.waitFor(() => expect(f.appendMessage).toHaveBeenCalledWith(expect.objectContaining({ id: 'read-only-1', seq: 42 })))
  f.wiring.dispose()
})

// A folder rule of the chat refuses the sent file when it is committed. The same file gets the same answer while the
// rule stands, so its failed row offers no resend (only discard); a send the network failed is still resent.
it('a file a folder rule refuses offers no resend; a send the network failed still does', async () => {
  vi.spyOn(attachmentEndpoint, 'attachmentsEndpoint').mockResolvedValue(endpoint)
  const committed = vi.spyOn(attachmentsApi, 'sendAttachments').mockRejectedValue(new attachmentsApi.AttachmentsError('commit', 400, 'workspace_rule_denied',
    'A folder rule of this chat does not allow putting /附件/setup.exe there: 群里不收可执行文件.', JSON.stringify({ op: 'create', path: '/附件/setup.exe', line: 8, message: '群里不收可执行文件' })))
  const f = wiringHarness('ruled-1')
  const row = { ...optimisticMessage('ruled-1'), content_type: 'attachment' as const }
  await f.wiring.stageAttachment(row)
  await f.wiring.commitAttachment(row, { staging_key: 'staged', sha256: 'ab'.repeat(32), size_bytes: 5 }, nativeCommit('ruled-1', 'setup.exe'))
  await vi.waitFor(() => expect(f.messages().find(m => m.id === 'ruled-1')).toMatchObject({ local_send_state: 'failed', local_send_retryable: false }))
  expect(f.messages().find(m => m.id === 'ruled-1')!.local_send_error).toContain('群里不收可执行文件')
  expect(committed).toHaveBeenCalledOnce()
  expect(outboxRows()).toEqual([expect.objectContaining({ clientMessageId: 'ruled-1', state: 'failed', refusedByRule: true })])

  f.wiring.dispose()

  committed.mockRejectedValue(new TypeError('Failed to fetch'))
  vi.spyOn(chatService, 'getMessageById').mockResolvedValue(null)
  const g = wiringHarness('offline-1')
  const other = { ...optimisticMessage('offline-1'), content_type: 'attachment' as const }
  await g.wiring.stageAttachment(other)
  vi.useFakeTimers()
  try {
    await g.wiring.commitAttachment(other, { staging_key: 'staged-2', sha256: 'cd'.repeat(32), size_bytes: 5 }, nativeCommit('offline-1', 'notes.txt'))
    await vi.advanceTimersByTimeAsync(25_000)
  } finally { vi.useRealTimers() }
  await vi.waitFor(() => expect(g.messages().find(m => m.id === 'offline-1')).toMatchObject({ local_send_state: 'failed', local_send_retryable: true }))
  expect(outboxRows().find(r => r.clientMessageId === 'offline-1')).not.toHaveProperty('refusedByRule')
  g.wiring.dispose()
})


it('keeps sticker intent in a staged row, its retryable commit and the authoritative ordinary attachment', async () => {
  vi.spyOn(attachmentEndpoint, 'attachmentsEndpoint').mockResolvedValue(endpoint)
  let answer!: () => void
  const committed = vi.spyOn(attachmentsApi, 'sendAttachments').mockImplementation(async (_endpoint, _route, files) => {
    await new Promise<void>(resolve => { answer = resolve })
    return files.map(args => ({ ...persistedMessage(args.message_id), content_type: 'attachment', file_item_id: 'group-file', is_sticker: true }))
  })
  const id = 'sticker-1'
  const f = wiringHarness(id)
  const row = { ...optimisticMessage(id), content_type: 'attachment' as const, is_sticker: true }
  await f.wiring.stageAttachment(row)
  expect(outboxRows().find(row => row.clientMessageId === id)?.preview?.is_sticker).toBe(true)
  await f.wiring.commitAttachment(row, { staging_key: 'staged', sha256: 'ab'.repeat(32), size_bytes: 5 }, nativeCommit(id, 'sticker.webp', { is_sticker: true }))
  await vi.waitFor(() => expect(committed).toHaveBeenCalledOnce())
  expect(committed.mock.calls[0]![1]).toBe('commit')
  expect(committed.mock.calls[0]![2]).toEqual([expect.objectContaining({ message_id: id, is_sticker: true })])
  expect(outboxRows().find(row => row.clientMessageId === id)).toMatchObject({ preview: { is_sticker: true },
    operation: { kind: 'attachment', commit: { is_sticker: true } } })
  answer()
  await vi.waitFor(() => expect(f.appendMessage).toHaveBeenCalledWith(expect.objectContaining({ id, seq: 42, file_item_id: 'group-file', is_sticker: true })))
  f.wiring.dispose()
})

it('renders the server-derived marker of a normal forward without sending a claimed sticker flag', async () => {
  vi.spyOn(attachmentEndpoint, 'attachmentsEndpoint').mockResolvedValue(endpoint)
  const forwarded = vi.spyOn(attachmentsApi, 'sendAttachments').mockImplementation(async (_endpoint, _route, files) =>
    files.map(args => ({ ...persistedMessage(args.message_id), content_type: 'attachment', file_item_id: 'forwarded-file', is_sticker: true })))
  const f = wiringHarness('source')
  const source = { ...persistedMessage('source'), content_type: 'attachment' as const, file_item_id: 'source-file', is_sticker: true }
  await f.wiring.forward(source, 'chat-1', 'owner-1')
  await vi.waitFor(() => expect(forwarded).toHaveBeenCalledOnce())
  expect(forwarded.mock.calls[0]![1]).toBe('forward')
  expect(forwarded.mock.calls[0]![2][0]).toMatchObject({ source_message_id: 'source', chat_id: 'chat-1' })
  expect(forwarded.mock.calls[0]![2][0]).not.toHaveProperty('is_sticker')
  await vi.waitFor(() => expect(f.appendMessage).toHaveBeenCalledWith(expect.objectContaining({ file_item_id: 'forwarded-file', is_sticker: true })))
  f.wiring.dispose()
})

// gugu#5530 A review longer than one message holds is one send: the outbox delivers it as the message and, after it, the
// rest of its comments in messages of their own whose ids come from the message's.
describe('a send whose comments one message cannot hold', () => {
  // About 40 KB each as stored: one comment per message.
  const review = (count: number, size = 20_000) => Array.from({ length: count }, (_, i) => ({
    number: i + 1, target: 'draft.html', comment: `${i + 1} ${'x'.repeat(size)}`, promptText: `## ${i + 1}\n${'x'.repeat(size)}` }))
  /** The server: each id is one message, its first write wins; `drop(id, call)` loses the answer after the write. */
  function server(drop: (id: string, call: number) => boolean = () => false) {
    const stored: { id: string; comments: number[] }[] = []
    const calls = new Map<string, number>()
    const write = (id: string, comments: number[]) => {
      const call = (calls.get(id) ?? 0) + 1
      calls.set(id, call)
      if (!stored.some(row => row.id === id)) stored.push({ id, comments })
      if (drop(id, call)) throw new Error('Failed to fetch')
      return { ...persistedMessage(id), seq: 42 + stored.findIndex(row => row.id === id) }
    }
    vi.spyOn(chatService, 'sendMessage').mockImplementation(async (_chat, _sender, _content, id, _type, options) =>
      write(id!, (options?.annotations ?? []).map(row => row.number)))
    return { stored, write }
  }
  const followers = (id: string, count: number) => Array.from({ length: count }, (_, i) => followingMessageId(id, i + 1))
  const queued = () => box.items().filter(item => item.kind === 'chatMessage')
  const realTimeout = globalThis.setTimeout
  /** Fake time in small steps with real turns between them, so the store's own I/O keeps pace with the retry clock (a
   * restored box loads its items in the first steps). */
  async function drain() {
    for (let step = 0; step < 240 && (step < 8 || queued().length); step++) {
      await vi.advanceTimersByTimeAsync(250)
      await new Promise(resolve => realTimeout(resolve, 2))
    }
  }

  it('delivers the message with its first comments, then the rest in order under ids derived from it', async () => {
    const { stored } = server()
    const f = wiringHarness('review')
    await f.wiring.enqueue({ ...enqueueInput('review'), annotations: review(3) })
    await vi.waitFor(() => expect(queued()).toEqual([]))
    const [second, third] = followers('review', 2)
    expect(stored).toEqual([{ id: 'review', comments: [1] }, { id: second, comments: [2] }, { id: third, comments: [3] }])
    f.wiring.dispose()
  })

  it('a replay after a lost answer writes no message twice and keeps the order', async () => {
    vi.useFakeTimers()
    const [second] = followers('review', 1)
    // The server took the message and the second one, but their answers were lost once each.
    const { stored } = server((id, call) => call === 1 && (id === 'review' || id === second))
    const f = wiringHarness('review')
    await f.wiring.enqueue({ ...enqueueInput('review'), annotations: review(4) })
    await drain()
    expect(queued()).toEqual([])
    expect(stored.map(row => row.comments)).toEqual([[1], [2], [3], [4]])
    expect(new Set(stored.map(row => row.id)).size).toBe(4)
    f.wiring.dispose()
  })

  it('an app that quit halfway goes on after the restart: 1, 2, 3, 4, none twice', async () => {
    vi.useFakeTimers()
    const storage = memoryStorage()
    box.dispose()
    box = createOutbox({ storage, account: fakeAccount('owner-1') })
    ;(globalThis as Record<string, unknown>).__GUGU_OUTBOX__ = box
    const [, third] = followers('review', 2)
    // The third went to the server, then the app quit before its answer came.
    let quit = true
    const { stored } = server(id => quit && id === third)
    const first = wiringHarness('review')
    await first.wiring.enqueue({ ...enqueueInput('review'), annotations: review(4) })
    for (let step = 0; step < 40 && stored.length < 3; step++) { await vi.advanceTimersByTimeAsync(5); await new Promise(resolve => realTimeout(resolve, 2)) }
    expect(stored.map(row => row.comments)).toEqual([[1], [2], [3]])
    first.wiring.dispose()
    box.dispose()
    quit = false
    box = createOutbox({ storage, account: fakeAccount('owner-1') })
    ;(globalThis as Record<string, unknown>).__GUGU_OUTBOX__ = box
    const second = wiringHarness('review')
    second.wiring.restoreAndWatch()
    await drain()
    expect(queued()).toEqual([])
    expect(stored.map(row => row.comments)).toEqual([[1], [2], [3], [4]])
    expect(new Set(stored.map(row => row.id)).size).toBe(4)
    second.wiring.dispose()
  })

  it('an app that dies after queueing the send but before its later comments are on disk sends 1, 2, 3, 4 after the restart, none twice', async () => {
    vi.useFakeTimers()
    const storage = memoryStorage()
    box.dispose()
    box = createOutbox({ storage, account: fakeAccount('owner-1') })
    ;(globalThis as Record<string, unknown>).__GUGU_OUTBOX__ = box
    const later = followers('review', 3)
    // The process dies inside the first write of a later comment: that write never lands, and nothing runs after it.
    storage.beforeWrite = async puts => { if (puts.some(item => later.includes(item.id))) await new Promise(() => {}) }
    const { stored } = server()
    vi.mocked(chatService.sendMessage).mockClear()
    const first = wiringHarness('review')
    void first.wiring.enqueue({ ...enqueueInput('review'), annotations: review(4) })
    await vi.waitFor(() => expect([...storage.rows.keys()].some(key => key.endsWith('/review'))).toBe(true))
    await new Promise(resolve => realTimeout(resolve, 20))
    expect([...storage.rows.values()].map(item => item.id)).toEqual(['review'])
    expect(chatService.sendMessage).not.toHaveBeenCalled()
    first.wiring.dispose()
    storage.beforeWrite = undefined
    box.dispose()
    box = createOutbox({ storage, account: fakeAccount('owner-1') })
    ;(globalThis as Record<string, unknown>).__GUGU_OUTBOX__ = box
    const next = wiringHarness('review')
    next.wiring.restoreAndWatch()
    await drain()
    expect(queued()).toEqual([])
    expect(stored).toEqual([{ id: 'review', comments: [1] }, ...later.map((id, i) => ({ id, comments: [i + 2] }))])
    expect(vi.mocked(chatService.sendMessage).mock.calls.map(call => call[3])).toEqual(['review', ...later])
    next.wiring.dispose()
  })

  /** The outbox over `storage` as a new run finds it: the window closed, the app started again. */
  function reopen(storage: ReturnType<typeof memoryStorage>) {
    box.dispose()
    box = createOutbox({ storage, account: fakeAccount('owner-1') })
    ;(globalThis as Record<string, unknown>).__GUGU_OUTBOX__ = box
  }
  /** A pasted file (no disk path) sent with a review of four comments: the file carries the first. */
  async function sendPastedFileWithReview(f: ReturnType<typeof wiringHarness>, write: (id: string, comments: number[]) => unknown) {
    vi.spyOn(attachmentEndpoint, 'attachmentsEndpoint').mockResolvedValue(endpoint)
    vi.spyOn(attachmentEndpoint, 'commitPreparedChatAttachment').mockImplementation(async (_endpoint, _prepared, args) =>
      ({ ...write(args.message_id, (args.annotations ?? []).map(row => row.number)) as object, content_type: 'attachment' }))
    const row = { ...optimisticMessage('file-1'), content_type: 'attachment' as const }
    await f.wiring.stageAttachment(row)
    await f.wiring.commitAttachment(row, { local: new File(['bytes'], 'shot.png') }, nativeCommit('file-1', 'shot.png', { caption: 'review', annotations: review(4) }))
  }

  // gugu#5530 Dot P1: an older version reads the file back as sent and drops its record. Whatever that record held of the
  // review, the rest of it is queued on its own and still goes.
  it.each([
    ['the link drops before the second message', 'down'],
    ['the second message is written and its answer lost', 'second'],
    ['the third message is written and its answer lost', 'third'],
  ] as const)('a file\'s later comments go even when an older version takes the file as the whole send: %s', async (_case, cut) => {
    vi.useFakeTimers()
    const storage = memoryStorage()
    reopen(storage)
    const [second, third] = followers('file-1', 2)
    // `quit`: the app is closing, nothing more reaches the server; `cutDone`: the cut happened once.
    let quit = false, cutDone = false
    const stored: { id: string; comments: number[] }[] = []
    const write = (id: string, comments: number[]) => {
      if (quit) throw new Error('Failed to fetch')
      if (!cutDone && cut === 'down' && id === second) { quit = cutDone = true; throw new Error('Failed to fetch') }
      if (!stored.some(row => row.id === id)) stored.push({ id, comments })
      if (!cutDone && (cut === 'second' && id === second || cut === 'third' && id === third)) { quit = cutDone = true; throw new Error('Failed to fetch') }
      return { ...persistedMessage(id), seq: 42 + stored.findIndex(row => row.id === id) }
    }
    vi.spyOn(chatService, 'sendMessage').mockImplementation(async (_chat, _sender, _content, id, _type, options) => write(id!, (options?.annotations ?? []).map(row => row.number)))
    vi.spyOn(chatService, 'getMessageById').mockImplementation(async id => stored.some(row => row.id === id) ? { ...persistedMessage(id), content_type: 'attachment' } : null)
    const first = wiringHarness('file-1')
    await sendPastedFileWithReview(first, write)
    for (let step = 0; step < 40 && !quit; step++) { await vi.advanceTimersByTimeAsync(5); await new Promise(resolve => realTimeout(resolve, 2)) }
    expect(quit).toBe(true)
    first.wiring.dispose()
    // The older version: its file row is read back as sent and removed; it knows nothing else of the send.
    for (const key of [...storage.rows.keys()]) if (key.endsWith('/file-1')) storage.rows.delete(key)
    quit = false
    reopen(storage)
    const next = wiringHarness('file-1')
    next.wiring.restoreAndWatch()
    await drain()
    expect(queued()).toEqual([])
    expect(stored.map(row => row.comments)).toEqual([[1], [2], [3], [4]])
    expect(new Set(stored.map(row => row.id)).size).toBe(4)
    next.wiring.dispose()
  })

  // gugu#5530 Dot P2: a later comment the server refuses stays failed after a restart, and can be sent again from there:
  // the pasted file went already, only the comments are left.
  it('a refused later comment of a pasted file can be retried after a restart', async () => {
    vi.useFakeTimers()
    const storage = memoryStorage()
    reopen(storage)
    const [, third] = followers('file-1', 2)
    let refuse = true
    const { stored, write } = server()
    vi.mocked(chatService.sendMessage).mockImplementation(async (_chat, _sender, _content, id, _type, options) => {
      if (refuse && id === third) throw Object.assign(new Error('refused'), { code: 'P0001' })
      return write(id!, (options?.annotations ?? []).map(row => row.number))
    })
    const first = wiringHarness('file-1')
    await sendPastedFileWithReview(first, write)
    await drain()
    expect(stored.map(row => row.comments)).toEqual([[1], [2]])
    first.wiring.dispose()
    reopen(storage)
    const next = wiringHarness('file-1')
    next.wiring.restoreAndWatch()
    await vi.waitFor(() => expect(next.messages().find(row => row.local_send_state === 'failed')).toMatchObject({ id: third, local_send_retryable: true }))
    refuse = false
    next.wiring.retrySend(third)
    await drain()
    // The one after it failed with it, waiting for it ("前一条消息未发送"): it is sent again as any such message is.
    const [, , fourth] = followers('file-1', 3)
    expect(next.messages().find(row => row.id === fourth)).toMatchObject({ local_send_state: 'failed', local_send_retryable: true })
    next.wiring.retrySend(fourth)
    await drain()
    expect(queued()).toEqual([])
    expect(stored.map(row => row.comments)).toEqual([[1], [2], [3], [4]])
    next.wiring.dispose()
  })

  // gugu#5530 Dot P1 (review 6321560730): the files of one send go together. The file with the words may be sent by
  // another file's delivery, so the send waits until the rest of its comments are on disk, whichever file delivers it.
  it.each(['staged', 'native'] as const)('a %s send of two files goes only once the later comments of the file with the words are on disk', async (route) => {
    vi.useFakeTimers()
    const storage = memoryStorage()
    reopen(storage)
    const later = followers('file-b', 3)
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    storage.beforeWrite = async puts => { if (puts.some(item => later.includes(item.id))) await held }
    const { stored, write } = server()
    vi.spyOn(attachmentEndpoint, 'attachmentsEndpoint').mockResolvedValue(endpoint)
    const sent = (id: string, annotations: { number: number }[] | undefined) => ({ ...write(id, (annotations ?? []).map(row => row.number)), content_type: 'attachment' })
    const together = route === 'staged'
      ? vi.spyOn(attachmentsApi, 'sendAttachments').mockImplementation(async (_endpoint, _route, files) =>
        files.map(args => sent(args.message_id, (args as { annotations?: { number: number }[] }).annotations)))
      : vi.spyOn(attachmentEndpoint, 'publishKeptSend').mockImplementation(async files => files.map(({ message }) => sent(message.message_id, message.annotations)))
    const f = wiringHarness('file-a')
    const group = { send_group_id: 'send-1', send_group_size: 2 }
    const rows = ['file-a', 'file-b'].map(id => ({ ...optimisticMessage(id), content_type: 'attachment' as const, ...group }))
    for (const row of rows) await f.wiring.stageAttachment(row)
    const prepared = (index: number) => route === 'staged' ? { staging_key: `staged-${index}`, sha256: 'ab'.repeat(32), size_bytes: 5 } : { local: new File(['bytes'], `${index}.png`) }
    await f.wiring.commitAttachment(rows[0]!, prepared(0), nativeCommit('file-a', 'a.png', group))
    void f.wiring.commitAttachment(rows[1]!, prepared(1), nativeCommit('file-b', 'b.png', { ...group, caption: 'review', annotations: review(4) }))
    for (let step = 0; step < 20; step++) { await vi.advanceTimersByTimeAsync(250); await new Promise(resolve => realTimeout(resolve, 2)) }
    expect(together).not.toHaveBeenCalled()
    release()
    await drain()
    expect(queued()).toEqual([])
    expect(together).toHaveBeenCalledOnce()
    expect(stored).toEqual([{ id: 'file-a', comments: [] }, { id: 'file-b', comments: [1] }, ...later.map((id, i) => ({ id, comments: [i + 2] }))])
    f.wiring.dispose()
  })

  // gugu#5530 Dot P1 (review 6321560730): once the send itself is on disk it is the outbox's. A later comment the disk
  // refuses at first does not reject the send (which would hand the review back to the composer); delivery queues it again.
  it('a later comment the disk refuses at first leaves the send queued and sent, never handed back to the composer', async () => {
    vi.useFakeTimers()
    const storage = memoryStorage()
    reopen(storage)
    const [second] = followers('review', 1)
    let refused = false
    storage.beforeWrite = async puts => { if (!refused && puts.some(item => item.id === second)) { refused = true; throw new DOMException('aborted', 'AbortError') } }
    const { stored } = server()
    const f = wiringHarness('review')
    await expect(f.wiring.enqueue({ ...enqueueInput('review'), annotations: review(4) })).resolves.toBeUndefined()
    expect(refused).toBe(true)
    expect(f.messages().map(row => row.id)).toContain('review')
    await drain()
    expect(queued()).toEqual([])
    expect(stored.map(row => row.comments)).toEqual([[1], [2], [3], [4]])
    f.wiring.dispose()
  })

  // gugu#5530 Dot P2 (review 6321560730): the rows waiting to go are in the order they go, though queued in one millisecond.
  it('shows the waiting messages of a long review in the order they go, all queued in the same millisecond', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-13T10:00:00.000Z'))
    vi.spyOn(chatService, 'sendMessage').mockImplementation(() => new Promise(() => {}))
    const f = wiringHarness('review')
    await f.wiring.enqueue({ ...enqueueInput('review'), annotations: review(4) })
    const ids = ['review', ...followers('review', 3)]
    expect(orderMessages(f.messages()).map(row => row.id).filter(id => ids.includes(id))).toEqual(ids)
    expect(f.messages().find(row => row.id === 'review')?.annotations?.map(row => row.number)).toEqual([1])
    f.wiring.dispose()
  })

  // gugu#5530 Dot P2 (reviews 6321796275, 6321938511): a file is staged at one time and sent at another; its later
  // comments take their places from when it was sent, as its record keeps it, whether queued at once or again later.
  it('places the later comments of a file after when it was sent, also when one of them is queued again later', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-13T10:00:00.000Z'))
    const storage = memoryStorage()
    reopen(storage)
    const later = followers('file-1', 3)
    let refused = false
    storage.beforeWrite = async puts => { if (!refused && puts.some(item => item.id === later[1])) { refused = true; throw new DOMException('aborted', 'AbortError') } }
    vi.spyOn(attachmentEndpoint, 'attachmentsEndpoint').mockResolvedValue(endpoint)
    vi.spyOn(attachmentsApi, 'sendAttachments').mockImplementation(() => new Promise(() => {}))
    const f = wiringHarness('file-1')
    const row = { ...optimisticMessage('file-1'), content_type: 'attachment' as const }
    await f.wiring.stageAttachment(row)
    vi.setSystemTime(new Date('2026-12-13T10:00:07.000Z'))
    await f.wiring.commitAttachment(row, { staging_key: 'staged-1', sha256: 'ab'.repeat(32), size_bytes: 5 }, nativeCommit('file-1', 'shot.png', { caption: 'review', annotations: review(4) }))
    for (let step = 0; step < 40 && !later.every(id => box.get(id)); step++) { await vi.advanceTimersByTimeAsync(250); await new Promise(resolve => realTimeout(resolve, 2)) }
    expect(refused).toBe(true)
    const at = (id: string) => Date.parse((box.get(id)!.payload as ChatSend).enqueuedAt)
    expect(later.map(id => at(id) - Date.parse('2026-12-13T10:00:07.000Z'))).toEqual([1, 2, 3])
    expect(orderMessages(f.messages()).map(message => message.id).filter(id => id === 'file-1' || later.includes(id))).toEqual(['file-1', ...later])
    f.wiring.dispose()
  })

  it('keeps a message queued while the file was prepared before the file\'s later comments, also after a restart', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-13T10:00:00.000Z'))
    const storage = memoryStorage()
    reopen(storage)
    const later = followers('file-1', 3)
    vi.spyOn(attachmentEndpoint, 'attachmentsEndpoint').mockResolvedValue(endpoint)
    vi.spyOn(attachmentsApi, 'sendAttachments').mockImplementation(() => new Promise(() => {}))
    vi.spyOn(chatService, 'sendMessage').mockImplementation(() => new Promise(() => {}))
    const f = wiringHarness('file-1')
    const row = { ...optimisticMessage('file-1'), content_type: 'attachment' as const }
    await f.wiring.stageAttachment(row)
    vi.setSystemTime(new Date('2026-12-13T10:00:04.000Z'))
    await f.wiring.enqueue(enqueueInput('typed-meanwhile'))
    vi.setSystemTime(new Date('2026-12-13T10:00:07.000Z'))
    await f.wiring.commitAttachment(row, { staging_key: 'staged-1', sha256: 'ab'.repeat(32), size_bytes: 5 }, nativeCommit('file-1', 'shot.png', { caption: 'review', annotations: review(4) }))
    const shown = (rows: MessageItem[]) => orderMessages(rows).map(message => message.id).filter(id => id === 'file-1' || id === 'typed-meanwhile' || later.includes(id))
    f.wiring.dispose()
    reopen(storage)
    const next = wiringHarness('file-1')
    next.wiring.restoreAndWatch()
    for (let step = 0; step < 8; step++) { await vi.advanceTimersByTimeAsync(5); await new Promise(resolve => realTimeout(resolve, 2)) }
    expect(shown(next.messages())).toEqual(['file-1', 'typed-meanwhile', ...later])
    next.wiring.dispose()
  })

  it('a send whose comments fit one message (as every send queued by an older version does) goes as one message', async () => {
    const { stored } = server()
    const f = wiringHarness('short')
    await f.wiring.enqueue({ ...enqueueInput('short'), annotations: review(20, 100) })
    await vi.waitFor(() => expect(queued()).toEqual([]))
    expect(stored).toEqual([{ id: 'short', comments: Array.from({ length: 20 }, (_, i) => i + 1) }])
    f.wiring.dispose()
  })
})
