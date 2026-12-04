// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createOutboxWiring, type OutboxWiringIo } from '../../../../apps/desktop/src/store/chatOutboxWiring'
import { createMemoryLocalSyncDb } from '../../../../apps/desktop/src/lib/localSyncDb'
import { openImRepository } from '../../../../apps/desktop/src/lib/imRepository'
import { createOutbox, type Outbox, type OutboxItem } from '../../../../apps/desktop/src/lib/outbox/core'
import { recordOf, type ChatSend } from '../../../../apps/desktop/src/store/chatOutbox'
import { fakeAccount, memoryStorage } from '../store/chatOutboxHarness'
import { chatService } from '../../../../apps/desktop/src/lib/chat'
import type { MessageItem } from '@gugu/core/shared/types/chat'
const { attachmentForward, fileShare, prepare, commit, resolveFile, disposeFile, nativeSend } = vi.hoisted(() => ({
  attachmentForward: vi.fn(), fileShare: vi.fn(), prepare: vi.fn(), commit: vi.fn(), resolveFile: vi.fn(), disposeFile: vi.fn(), nativeSend: vi.fn(),
}))
vi.mock('../../../../apps/desktop/src/lib/attachmentsEndpoint', () => ({ attachmentsEndpoint: async () => ({ token: 'fixture' }), prepareChatAttachment: prepare, commitPreparedChatAttachment: nativeSend, commitCloudChatAttachment: commit }))
vi.mock('@gugu/core/cloud/attachmentsApi', async original => ({ ...await original<typeof import('@gugu/core/cloud/attachmentsApi')>(), forwardAttachment: attachmentForward, shareAttachment: fileShare }))
vi.mock('../../../../apps/desktop/src/lib/fileAccess', () => ({ resolveFile, fileReader: (actorId: string) => ({ accountId: 'me', actorId }), fileReadSignal: () => new AbortController().signal }))
vi.mock('@gugu/core/shared/fileResolver', async original => ({ ...await original<typeof import('@gugu/core/shared/fileResolver')>(), snapshotBlob: async () => new Blob(['abc']) }))
vi.mock('../../../../apps/desktop/src/lib/readWriter', async original => ({ ...await original<typeof import('../../../../apps/desktop/src/lib/readWriter')>(), writeRead: vi.fn(async () => {}) }))
// The window's one outbox, real, over memory that outlives a restart (`restart` makes the next run's outbox).
let storage = memoryStorage()
let box: Outbox
function restart() {
  box?.dispose()
  box = createOutbox({ storage, account: fakeAccount('me'), online: () => () => {} })
  ;(globalThis as Record<string, unknown>).__GUGU_OUTBOX__ = box
}
const outboxRows = () => (box.items() as OutboxItem<ChatSend>[]).map(recordOf)
beforeEach(() => {
  storage = memoryStorage()
  restart()
  vi.clearAllMocks()
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => 'blob:fixture')
    static revokeObjectURL = vi.fn()
  })
  resolveFile.mockImplementation(async () => ({ status: 'ready', revision: { size_bytes: 3, content_type: 'text/plain' }, dispose: disposeFile }))
  prepare.mockImplementation(async () => ({ sha256: 'ab'.repeat(32), size_bytes: 3 }))
  commit.mockImplementation(async (_endpoint, args) => ({ ...source('attachment'), id: args.message_id, chat_id: args.chat_id, sender_user_id: args.sender_user_id, seq: 11 }))
})
afterEach(() => { box.dispose(); delete (globalThis as Record<string, unknown>).__GUGU_OUTBOX__; vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); window.localStorage.clear() })
function fixture(adapter = createMemoryLocalSyncDb()) {
  const repository = openImRepository('me', { adapter, storage: window.localStorage })
  let rows: MessageItem[] = []
  const io: OutboxWiringIo = { getImRepository: () => repository, user: () => ({ id: 'me', nickname: 'Me', avatarUrl: null }),
    chats: () => [], identity: () => undefined, chatShown: (id) => id === 'destination', activeThreadRootId: () => null,
    setMessagesAndCache: update => { rows = update(rows) }, setThreadMessages: () => {}, patchChat: vi.fn(), toast: vi.fn(),
    appendMessage: row => { rows = [...rows.filter(r => r.id !== row.id), row] },
  }
  return { wiring: createOutboxWiring(io), repository, adapter, io, rows: () => rows }
}
function source(type = 'text'): MessageItem {
  return { id: 'source', chat_id: 'origin', sender_user_id: 'other', content: 'selected body', content_type: type as MessageItem['content_type'],
    seq: 3, reactions: [], to_user_ids: ['private-reader'], is_whisper: true, reply_to_message_id: null, retracted_at: null,
    created_at: new Date(0).toISOString(), is_mine: false, delivered: true, delivery_status: null }
}
it('queues the selected body and forwards text with one stable id, without a source lookup', async () => {
  const f = fixture()
  const lookup = vi.spyOn(chatService, 'getMessageById')
  const send = vi.spyOn(chatService, 'sendMessage').mockImplementation(async (chat, actor, content, id) => ({ ...source(), id, chat_id: chat, sender_user_id: actor, content, seq: 10 }))
  await f.wiring.forward(source(), 'destination', 'me')
  const id = f.rows()[0].id
  await f.wiring.outbox.delivered(id)
  expect(send).toHaveBeenCalledWith('destination', 'me', 'selected body', id, 'text', expect.objectContaining({ forwardedFromMessageId: 'source', isWhisper: false, toUserIds: null }))
  expect(lookup).not.toHaveBeenCalled()
  expect(outboxRows()).toEqual([])
  f.wiring.dispose()
})

const deniedId = 'b42c859e-0422-4446-b219-b812edae541b'
const lastId = '42006792-f8a6-4a13-9b41-b03d00a7f849'
const ref = { itemId: '06654938-aaba-4518-864e-8fba02ecaaab', name: 'brief.txt', mimeType: 'text/plain', sizeBytes: 3 }
function session(files = [ref], format: 'stored' | 'linked' = 'stored'): MessageItem {
  const card = { v: 1, type: 'task', text: 'read these', deviceId: 'device', machineLabel: 'Computer',
    agentUserId: 'agent', agentName: 'Agent', sessionId: 'session', projectId: 'project' }
  const content = format === 'stored' ? { ...card, files }
    : { ...card, text: card.text + '\n\n' + files.map(file => `[${file.name}](gugu-file://${file.itemId})`).join('\n') }
  return { ...source('card'), content: JSON.stringify(content) }
}
function acknowledgeCard() {
  return vi.spyOn(chatService, 'sendMessage').mockImplementation(async (chat, actor, content, id) => ({ ...source('card'), id, chat_id: chat, sender_user_id: actor, content, seq: 10 }))
}

it.each(['stored', 'linked'] as const)('persists the file dependency from a %s task card and replays it after restart', async format => {
  const f = fixture()
  const send = vi.spyOn(chatService, 'sendMessage').mockImplementation(() => new Promise(() => {}))
  const { forward } = f.wiring
  await forward(session([ref], format), 'destination', 'me')
  const stored = outboxRows()
  const card = stored.find(row => row.payload.contentType === 'card')!
  const attachment = stored.find(row => row.operation?.kind === 'attachment')!
  expect(attachment).toMatchObject({ dependsOn: card.clientMessageId, state: 'pending', operation: { commit: { message_id: attachment.clientMessageId } } })
  expect(commit).not.toHaveBeenCalled()
  f.wiring.dispose()
  restart()
  const order: string[] = []
  send.mockImplementation(async (chat, actor, content, id) => {
    order.push(id); return { ...source('card'), id, chat_id: chat, sender_user_id: actor, content, seq: 10 }
  })
  commit.mockImplementation(async (_endpoint, args) => {
    order.push(args.message_id)
    return { ...source('attachment'), id: args.message_id, chat_id: args.chat_id, sender_user_id: args.sender_user_id, seq: 11 }
  })
  const recovered = fixture(f.adapter)
  await recovered.wiring.outbox.restore()
  await recovered.wiring.outbox.delivered(attachment.clientMessageId)
  expect(order).toEqual([card.clientMessageId, attachment.clientMessageId])
  expect(resolveFile).toHaveBeenCalledOnce()
  expect(prepare).toHaveBeenCalledOnce()
  expect(outboxRows()).toEqual([])
  recovered.wiring.dispose()
})

it('forwards the original media type of an extensionless task attachment', async () => {
  const f = fixture()
  acknowledgeCard()
  resolveFile.mockResolvedValue({ status: 'ready', revision: { size_bytes: 3, content_type: 'text/markdown' }, dispose: disposeFile })
  await f.wiring.forward(session([{ ...ref, name: 'README', mimeType: 'text/markdown' }]), 'destination', 'me')
  const forwarded = f.rows().find(row => row.content_type === 'attachment')!
  await f.wiring.outbox.delivered(forwarded.id)
  expect(prepare.mock.calls[0]![1]).toMatchObject({ name: 'README', type: 'text/markdown' })
  expect(commit.mock.calls[0]![1]).toMatchObject({ file_name: 'README', content_type: 'text/markdown' })
  f.wiring.dispose()
})

it('resolves as the forwarding person, skips unreadable files, warns by name and retains the card and readable files', async () => {
  const f = fixture()
  acknowledgeCard()
  resolveFile.mockImplementation(async (reference, reader) => {
    expect(reader).toEqual({ accountId: 'me', actorId: 'me' })
    return reference.item_id === deniedId ? { status: 'gone' } : { status: 'ready', revision: { size_bytes: 3, content_type: 'text/plain' }, dispose: disposeFile }
  })
  await f.wiring.forward(session([ref, { ...ref, itemId: deniedId, name: 'private.txt' }, { ...ref, itemId: lastId }]), 'destination', 'me')
  await Promise.all(f.rows().filter(row => row.content_type === 'attachment').map(row => f.wiring.outbox.delivered(row.id)))
  expect(f.rows().filter(row => row.content_type === 'card')).toHaveLength(1)
  expect(prepare).toHaveBeenCalledTimes(2)
  expect(commit).toHaveBeenCalledTimes(2)
  expect(disposeFile).toHaveBeenCalledTimes(2)
  expect(resolveFile).toHaveBeenNthCalledWith(2, { item_id: deniedId }, { accountId: 'me', actorId: 'me' }, expect.anything())
  expect(f.io.toast).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('private.txt'), 'warning')
  f.wiring.dispose()
})

it('keeps the same card and file UUID through lost responses and retries without resolving or staging the file again', async () => {
  vi.useFakeTimers()
  const f = fixture()
  const send = acknowledgeCard()
  send.mockRejectedValueOnce(new TypeError('card response lost'))
  commit.mockRejectedValueOnce(new TypeError('file response lost'))
  // The lost file commit never landed: its retry reads no message back and commits again.
  vi.spyOn(chatService, 'getMessageById').mockResolvedValue(null)
  await f.wiring.forward(session(), 'destination', 'me')
  const ids = f.rows().map(row => row.id)
  let settled = false
  const delivered = f.wiring.outbox.delivered(ids[1]).finally(() => { settled = true })
  // Each acknowledgement also lands in the message store (IndexedDB steps off the faked clock): step the retry clock
  // until the second item is delivered rather than one fixed jump.
  for (let step = 0; step < 40 && !settled; step++) await vi.advanceTimersByTimeAsync(500)
  await delivered
  expect(send.mock.calls.map(args => args[3])).toEqual([ids[0], ids[0]])
  expect(commit.mock.calls.map(([, args]) => args.message_id)).toEqual([ids[1], ids[1]])
  expect(resolveFile).toHaveBeenCalledOnce()
  expect(prepare).toHaveBeenCalledOnce()
  expect(outboxRows()).toEqual([])
  f.wiring.dispose()
})

it('preserves the native storage decision and publishes only after its card is acknowledged', async () => {
  const f = fixture()
  let confirmCard!: (message: MessageItem) => void
  vi.spyOn(chatService, 'sendMessage').mockImplementation(() => new Promise(resolve => { confirmCard = resolve }))
  prepare.mockImplementation(async (_endpoint, file) => ({ local: file }))
  nativeSend.mockImplementation(async (_endpoint, _prepared, args) => ({ ...source('attachment'), id: args.message_id, chat_id: args.chat_id, sender_user_id: args.sender_user_id, seq: 11 }))
  const forwarding = f.wiring.forward(session(), 'destination', 'me')
  await vi.waitFor(() => expect(prepare).toHaveBeenCalledOnce())
  expect(nativeSend).not.toHaveBeenCalled()
  const card = f.rows().find(row => row.content_type === 'card')!
  confirmCard({ ...card, seq: 10, delivered: true })
  await forwarding
  await f.wiring.outbox.delivered(f.rows().find(row => row.content_type === 'attachment')!.id)
  expect(nativeSend).toHaveBeenCalledOnce()
  expect(commit).not.toHaveBeenCalled()
  f.wiring.dispose()
})

it('keeps a failed prepared-file intent visible and continues other files without the batch discard catch', async () => {
  const f = fixture()
  acknowledgeCard()
  prepare.mockRejectedValueOnce(new Error('upload unavailable'))
  await f.wiring.forward(session([ref, { ...ref, itemId: lastId }]), 'destination', 'me')
  await f.wiring.outbox.delivered(f.rows().filter(row => row.content_type === 'attachment')[1].id)
  const failed = outboxRows()
  expect(failed).toHaveLength(1)
  expect(failed[0]).toMatchObject({ state: 'failed', operation: { kind: 'upload' } })
  expect(f.rows().some(row => row.id === failed[0].clientMessageId)).toBe(true)
  expect(commit).toHaveBeenCalledOnce()
  expect(f.io.toast).toHaveBeenCalledOnce()
  f.wiring.dispose()
})
it('attachment forwarding uses the server operation with the same queued id', async () => {
  const f = fixture()
  attachmentForward.mockImplementation(async (_endpoint, args) => ({ ...source('attachment'), id: args.message_id, chat_id: args.chat_id, sender_user_id: args.sender_user_id, seq: 10 }))
  const send = vi.spyOn(chatService, 'sendMessage')
  await f.wiring.forward(source('attachment'), 'destination', 'me')
  const id = f.rows()[0].id
  await f.wiring.outbox.delivered(id)
  expect(attachmentForward).toHaveBeenCalledWith(expect.anything(), { source_message_id: 'source', message_id: id, chat_id: 'destination', sender_user_id: 'me', to_user_ids: [] })
  expect(send).not.toHaveBeenCalled()
  f.wiring.dispose()
})

it('folder file forwarding reuses its queued id after a lost response and never uploads bytes', async () => {
  vi.useFakeTimers()
  const f = fixture()
  fileShare.mockRejectedValueOnce(new TypeError('response lost')).mockImplementation(async (_endpoint, args) => ({
    ...source('attachment'), id: args.message_id, chat_id: args.chat_id, sender_user_id: args.sender_user_id, seq: 10,
  }))
  await f.wiring.forward({ itemId: 'file-id', document: false, name: 'proof.pdf' }, 'destination', 'me')
  const id = f.rows()[0].id
  const delivered = f.wiring.outbox.delivered(id)
  await vi.advanceTimersByTimeAsync(2000)
  await delivered
  expect(fileShare.mock.calls.map(([, args]) => args)).toEqual([
    { item_id: 'file-id', message_id: id, chat_id: 'destination', sender_user_id: 'me' },
    { item_id: 'file-id', message_id: id, chat_id: 'destination', sender_user_id: 'me' },
  ])
  f.wiring.dispose()
})
