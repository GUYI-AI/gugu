// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { chatHarness, deferred, flush, makeRecord, memoryStorage, type ChatHarness } from './chatOutboxHarness'
import type { ChatOutboxDeps } from '@/store/chatOutbox'
import { AttachmentsError } from '@gugu/core/cloud/attachmentsApi'
import { i18n } from '@/i18n'

const boxes: ChatHarness[] = []
function harness(deliver: ChatOutboxDeps['deliver'], extra?: Partial<ChatOutboxDeps>, storage?: ReturnType<typeof memoryStorage>) {
  const fixture = chatHarness(deliver, extra, { storage })
  boxes.push(fixture)
  return fixture
}
afterEach(() => {
  for (const fixture of boxes.splice(0)) fixture.box.dispose()
})

it('holds a staged file ahead of later messages and keeps its original position when the file commits', async () => {
  const deliver = vi.fn<ChatOutboxDeps['deliver']>(async record => record.clientMessageId)
  const { outbox } = harness(deliver)
  const localTimeline = { afterSeq: 12, createdAt: '2026-07-07T00:00:00.000Z' }
  const staged = makeRecord('file', { preview: { local_timeline: localTimeline }, operation: { kind: 'upload' } })
  await outbox.stageUpload(staged)
  await outbox.enqueue(makeRecord('later'))
  await flush()
  expect(deliver).not.toHaveBeenCalled()

  const committed = { ...staged, operation: { kind: 'message' as const }, preview: { file_item_id: 'stored-file' },
    enqueuedAt: '2026-07-07T00:00:10.000Z' }
  await expect(outbox.commitUpload(committed)).resolves.toBe(true)
  await Promise.all([outbox.delivered('file'), outbox.delivered('later')])

  expect(deliver.mock.calls.map(([record]) => record.clientMessageId)).toEqual(['file', 'later'])
  expect(deliver.mock.calls[0]?.[0]).toMatchObject({ enqueuedAt: staged.enqueuedAt,
    preview: { file_item_id: 'stored-file', local_timeline: localTimeline } })
})

it('restores an interrupted file as a failure and only sends after the file is selected again and committed', async () => {
  const deliver = vi.fn<ChatOutboxDeps['deliver']>(async record => record.clientMessageId)
  const storage = memoryStorage()
  const first = harness(deliver, undefined, storage)
  const staged = makeRecord('file', { operation: { kind: 'upload' } })
  await first.outbox.stageUpload(staged)
  first.box.dispose()

  const { outbox, row } = harness(deliver, undefined, storage)
  await expect(outbox.restore()).resolves.toEqual([expect.objectContaining({
    clientMessageId: 'file', state: 'failed', operation: { kind: 'upload' }, lastError: expect.any(String),
  })])
  await outbox.retry('file')
  expect(row('file')?.state).toBe('failed')
  expect(deliver).not.toHaveBeenCalled()
  await expect(outbox.resumeUpload('file')).resolves.toBe(true)
  expect(row('file')?.state).toBe('uploading')

  await expect(outbox.commitUpload({ ...staged, operation: { kind: 'message' } })).resolves.toBe(true)
  await outbox.delivered('file')
  expect(deliver).toHaveBeenCalledTimes(1)
})

it('delivers the prepared payload, acknowledges the queued record, and leaves sent side effects outside the lane', async () => {
  const order: string[] = []
  const sideEffects = deferred()
  const { outbox } = harness(async record => {
    order.push(`deliver:${record.payload.content}`)
    return 'receipt'
  }, {
    prepare: async record => {
      order.push(`prepare:${record.payload.content}`)
      return { ...record, payload: { ...record.payload, content: record.payload.content.toUpperCase() } }
    },
    ack: async (record, receipt) => {
      order.push(`ack:${record.payload.content}:${receipt}`)
      return 'confirmed'
    },
    onSent: async (record, receipt) => {
      order.push(`sent:${record.payload.content}:${receipt}`)
      await sideEffects.promise
    },
  })
  try {
    await outbox.enqueue(makeRecord('first'))
    await outbox.enqueue(makeRecord('second'))
    await Promise.all([outbox.delivered('first'), outbox.delivered('second')])

    await vi.waitFor(() => expect(order).toHaveLength(8))
    expect(order).toEqual([
      'prepare:msg-first', 'deliver:MSG-FIRST', 'ack:msg-first:receipt', 'sent:msg-first:confirmed',
      'prepare:msg-second', 'deliver:MSG-SECOND', 'ack:msg-second:receipt', 'sent:msg-second:confirmed',
    ])
  } finally {
    sideEffects.resolve()
  }
})

// A sent file lands in the chat's folder when it is committed; a folder rule that refuses it there is said in the
// rule author's words on the failed row (not the server's sentence for logs and agents), and is not sent again.
it('a file a folder rule refuses when committed fails with what the rule says', async () => {
  const refusal = new AttachmentsError('commit', 400, 'workspace_rule_denied',
    'A folder rule of this chat does not allow putting /附件/setup.exe there: 群里不收可执行文件. The rule (line 8, in match "/附件/*"): …',
    JSON.stringify({ op: 'create', path: '/附件/setup.exe', match: '/附件/*', line: 8, rule: 'deny create if ext == "exe"', message: '群里不收可执行文件' }))
  const deliver = vi.fn(async () => { throw refusal })
  const { outbox, row } = harness(deliver)
  await outbox.enqueue(makeRecord('file'))
  await vi.waitFor(() => expect(row('file')).toMatchObject({ state: 'failed' }))
  expect(row('file')!.lastError).toBe(i18n.t('composer.failureReason.folderRule', { ns: 'messaging', said: '群里不收可执行文件' }))
  expect(row('file')!.lastError).toContain('群里不收可执行文件')
  expect(deliver).toHaveBeenCalledTimes(1)
})

it('keeps an unconfigured file transfer as a named refusal on the failed row', async () => {
  const deliver = vi.fn(async () => { throw new AttachmentsError('commit', 503, 'not_configured', 'File transfer is not configured', 'file_transfer_not_configured') })
  const { outbox, row } = harness(deliver)
  await outbox.enqueue(makeRecord('file'))
  await vi.waitFor(() => expect(row('file')).toMatchObject({ state: 'failed', lastError: 'file_transfer_not_configured' }))
  expect(deliver).toHaveBeenCalledTimes(1)
})
