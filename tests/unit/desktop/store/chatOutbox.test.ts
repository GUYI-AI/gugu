// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { chatHarness, deferred, flush, makeRecord, memoryStorage, type ChatHarness } from './chatOutboxHarness'
import type { ChatOutboxDeps } from '@/store/chatOutbox'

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
