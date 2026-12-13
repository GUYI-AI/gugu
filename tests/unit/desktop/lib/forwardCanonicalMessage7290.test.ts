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
import { AttachmentsError } from '@gugu/core/cloud/attachmentsApi'
import { i18n } from '@/i18n'
const { attachmentForward, fileShare, prepare, commit, resolveFile, disposeFile, nativeSend, landed } = vi.hoisted(() => ({
  landed: vi.fn(), attachmentForward: vi.fn(), fileShare: vi.fn(), prepare: vi.fn(), commit: vi.fn(), resolveFile: vi.fn(), disposeFile: vi.fn(), nativeSend: vi.fn(),
}))
vi.mock('../../../../apps/desktop/src/lib/attachmentsEndpoint', () => ({ attachmentsEndpoint: async () => ({ token: 'fixture' }), prepareChatAttachment: prepare, commitPreparedChatAttachment: nativeSend, diskFileOf: () => undefined }))
vi.mock('@gugu/core/cloud/attachmentsApi', async original => ({ ...await original<typeof import('@gugu/core/cloud/attachmentsApi')>(), forwardAttachment: attachmentForward, shareAttachment: fileShare, commitAttachment: commit,
  // A send is its files in order, each answered as its own call would be.
  sendAttachments: async (endpoint: unknown, route: 'commit' | 'forward' | 'share', files: unknown[]) => {
    const one = { commit, forward: attachmentForward, share: fileShare }[route]
    const rows = []
    for (const file of files) rows.push(await one(endpoint, file))
    return rows
  } }))
vi.mock('../../../../apps/desktop/src/lib/messages/messageFileItems', () => ({ messageFileItems: landed }))
vi.mock('../../../../apps/desktop/src/lib/fileAccess', () => ({ resolveFile, fileReader: (actorId: string) => ({ accountId: 'me', actorId }), fileReadSignal: () => new AbortController().signal }))
vi.mock('../../../../apps/desktop/src/lib/readWriter', async original => ({ ...await original<typeof import('../../../../apps/desktop/src/lib/readWriter')>(), writeRead: vi.fn(async () => {}) }))
// The window's one outbox, real, over memory that outlives a restart (`restart` makes the next run's outbox).
let storage = memoryStorage()
let box: Outbox
function restart() {
  box?.dispose()
  box = createOutbox({ storage, account: fakeAccount('me') })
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
  prepare.mockImplementation(async (_endpoint, _file, scope) => ({ staging_key: `staged-${scope.request_id}` }))
  commit.mockImplementation(async (_endpoint, args) => ({ ...source('attachment'), id: args.message_id, chat_id: args.chat_id, sender_user_id: args.sender_user_id, seq: 11 }))
})
afterEach(() => { box.dispose(); delete (globalThis as Record<string, unknown>).__GUGU_OUTBOX__; vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); window.localStorage.clear() })
function fixture(adapter = createMemoryLocalSyncDb()) {
  const repository = openImRepository('me', { adapter })
  let rows: MessageItem[] = []
  const io: OutboxWiringIo = { getImRepository: () => repository, user: () => ({ id: 'me', nickname: 'Me', avatarUrl: null }),
    chats: () => [], identity: () => undefined, chatShown: (id) => id === 'destination', activeThreadRootId: () => null,
    setMessagesAndCache: update => { rows = update(rows) }, setThreadMessages: () => {}, sent: vi.fn(), toast: vi.fn(),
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

const lastId = '42006792-f8a6-4a13-9b41-b03d00a7f849'
const ref = { itemId: '06654938-aaba-4518-864e-8fba02ecaaab', name: 'brief.txt', mimeType: 'text/plain', sizeBytes: 3 }
function session(files = [ref], format: 'stored' | 'linked' = 'stored'): MessageItem {
  const card = { v: 1, type: 'task', text: 'read these', deviceId: 'device', machineLabel: 'Computer',
    agentUserId: 'agent', agentName: 'Agent', sessionId: 'session', projectId: 'project' }
  const content = format === 'stored' ? { ...card, files }
    : { ...card, text: card.text + '\n\n' + files.map(file => `[${file.name}](gugu-file://${file.itemId})`).join('\n') }
  return { ...source('card'), content: JSON.stringify(content) }
}

it.each(['stored', 'linked'] as const)('forwards a %s task card\'s files by reference ahead of it, the card linking their copies, also after a restart', async format => {
  const f = fixture()
  // Before the restart nothing comes back: the window closes with every send still open.
  const send = vi.spyOn(chatService, 'sendMessage').mockImplementation(() => new Promise(() => {}))
  fileShare.mockImplementation(() => new Promise(() => {}))
  await f.wiring.forward(session([ref, { ...ref, itemId: lastId }], format), 'destination', 'me')
  const stored = outboxRows()
  const files = stored.filter(row => row.operation?.kind === 'forward' && row.operation.source.kind === 'file')
  const card = stored.at(-1)!
  expect(files.map(row => row.operation)).toEqual([ref.itemId, lastId].map(id => ({ kind: 'forward', source: { kind: 'file', id } })))
  for (const [index, file] of files.entries()) {
    expect(file.dependsOn).toBeUndefined()
    expect(file).toMatchObject({ payload: { contentType: 'attachment' }, preview: { file_item_id: [ref.itemId, lastId][index] } })
  }
  expect(card.operation).toEqual({ kind: 'forward', source: { kind: 'message', id: 'source', copies: files.map(file => ({ itemId: (file.operation as { source: { id: string } }).source.id, messageId: file.clientMessageId })) } })
  f.wiring.dispose()
  restart()
  fileShare.mockClear()
  const order: string[] = []
  send.mockImplementation(async (chat, actor, content, id) => {
    order.push(id); return { ...source('card'), id, chat_id: chat, sender_user_id: actor, content, seq: 12 }
  })
  // The first file is copied where the card lands; the second was deleted from its folder before it went.
  fileShare.mockImplementation(async (_endpoint, args) => {
    order.push(args.message_id)
    if (args.item_id === lastId) throw new AttachmentsError('share', 404, 'workspace_item_not_found', `workspace item not found: ${lastId}`)
    return { ...source('attachment'), id: args.message_id, chat_id: args.chat_id, sender_user_id: args.sender_user_id, file_item_id: 'copy', seq: 11 }
  })
  landed.mockImplementation(async (ids: readonly string[]) => new Map(ids.filter(id => id === files[0]!.clientMessageId).map(id => [id, 'copy'])))
  const recovered = fixture(f.adapter)
  await recovered.wiring.outbox.restore()
  await recovered.wiring.outbox.delivered(card.clientMessageId)
  expect(order).toEqual([...files.map(file => file.clientMessageId), card.clientMessageId])
  expect(landed).toHaveBeenCalledWith(files.map(file => file.clientMessageId))
  const sent = JSON.parse(send.mock.calls[0]![2]) as { text: string; files?: unknown }
  expect(sent.text).toBe('read these\n\n[brief.txt](gugu-file://copy)\n[brief.txt]()')
  expect(sent.files).toBeUndefined()
  // The file that did not go stays as its own failed row, saying why in words.
  expect(outboxRows()).toEqual([expect.objectContaining({ clientMessageId: files[1]!.clientMessageId, state: 'failed', lastError: i18n.t('forward.fileGone', { ns: 'messaging' }) })])
  // No bytes move: nothing is read or uploaded again.
  expect(resolveFile).not.toHaveBeenCalled()
  expect(prepare).not.toHaveBeenCalled()
  recovered.wiring.dispose()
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
    { item_id: 'file-id', message_id: id, chat_id: 'destination', sender_user_id: 'me', to_user_ids: [] },
    { item_id: 'file-id', message_id: id, chat_id: 'destination', sender_user_id: 'me', to_user_ids: [] },
  ])
  f.wiring.dispose()
})

it('a forwarded file goes to the people the note addresses, with its caption, on every attempt under its queued id', async () => {
  vi.useFakeTimers()
  const f = fixture()
  fileShare.mockRejectedValueOnce(new TypeError('response lost')).mockImplementation(async (_endpoint, args) => ({
    ...source('attachment'), id: args.message_id, chat_id: args.chat_id, sender_user_id: args.sender_user_id, seq: 10,
  }))
  await f.wiring.forward({ itemId: 'file-id', document: false, name: 'proof.pdf' }, 'destination', 'me', { toUserIds: ['reader'], caption: '@Reader look' })
  const id = f.rows()[0].id
  expect(f.rows()[0]).toMatchObject({ to_user_ids: ['reader'], content: expect.stringMatching(/\n\[Caption\]\n@Reader look$/) })
  const delivered = f.wiring.outbox.delivered(id)
  await vi.advanceTimersByTimeAsync(2000)
  await delivered
  const attempt = { item_id: 'file-id', message_id: id, chat_id: 'destination', sender_user_id: 'me', to_user_ids: ['reader'], caption: '@Reader look' }
  expect(fileShare.mock.calls.map(([, args]) => args)).toEqual([attempt, attempt])
  f.wiring.dispose()
})

it('a forwarded file message carries the forwarder\'s caption in place of its own', async () => {
  const f = fixture()
  attachmentForward.mockImplementation(async (_endpoint, args) => ({ ...source('attachment'), id: args.message_id, chat_id: args.chat_id, sender_user_id: args.sender_user_id, seq: 10 }))
  const captioned = { ...source('attachment'), content: '[附件] a.png (image/png)\n[Size] 1\n[Kind] image\n[Caption]\nORIGINAL' }
  await f.wiring.forward(captioned, 'destination', 'me', { toUserIds: ['reader'], caption: '@Reader FORWARDER\n\n> ORIGINAL' })
  const id = f.rows()[0].id
  expect(f.rows()[0].content).toBe('[附件] a.png (image/png)\n[Size] 1\n[Kind] image\n[Caption]\n@Reader FORWARDER\n\n> ORIGINAL')
  await f.wiring.outbox.delivered(id)
  expect(attachmentForward).toHaveBeenCalledWith(expect.anything(), { source_message_id: 'source', message_id: id, chat_id: 'destination', sender_user_id: 'me',
    to_user_ids: ['reader'], caption: '@Reader FORWARDER\n\n> ORIGINAL' })
  f.wiring.dispose()
})
