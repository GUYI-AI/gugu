import { beforeEach, expect, it, vi } from 'vitest'
import { message } from '../../../../../../../tests/support/testHarness'
import { readSentReply } from '@/components/chat/useMessageReference'
import { readAuthorizedReplyPreviews } from '@/lib/chat'
import { visibleMessageRows } from '@/lib/messageIngest'

vi.mock('@/lib/chat', async original => ({ ...await original<object>(), readAuthorizedReplyPreviews: vi.fn() }))
vi.mock('@/lib/messageIngest', async original => ({ ...await original<object>(), visibleMessageRows: vi.fn() }))
const signal = new AbortController().signal
const key = { chatId: 'topic-a', messageId: 'sent-a' }
const reply = message({ id: 'sent-a', chat_id: 'topic-a', reply_to_message_id: 'original-a', reply_to_content: 'Alpha' })
beforeEach(() => {
  vi.mocked(readAuthorizedReplyPreviews).mockReset().mockResolvedValue([reply])
  vi.mocked(visibleMessageRows).mockReset().mockImplementation(async (_account, rows) => rows)
})

it('reads the actual outgoing message as the viewer, never a bare sequence shared by two topics', async () => {
  expect(await readSentReply('viewer', key, signal)).toMatchObject({ id: 'original-a', content: 'Alpha' })
  expect(readAuthorizedReplyPreviews).toHaveBeenCalledWith(['sent-a'], 'viewer', expect.any(AbortSignal))
  expect(await readSentReply('viewer', { ...key, chatId: 'topic-b' }, signal)).toBeNull()
  vi.mocked(readAuthorizedReplyPreviews).mockResolvedValueOnce([message({ id: 'sent-b', chat_id: 'topic-b',
    reply_to_message_id: 'original-b', reply_to_content: 'Beta' })])
  expect(await readSentReply('viewer', { chatId: 'topic-b', messageId: 'sent-b' }, signal)).toMatchObject({ id: 'original-b', content: 'Beta' })
})

it('does not redisplay past words across denial, withdrawal, or a local tombstone', async () => {
  for (const row of [null, { ...reply, retracted_at: '2026-12-21' }, { ...reply, reply_to_content: null }]) {
    vi.mocked(readAuthorizedReplyPreviews).mockResolvedValueOnce(row ? [row] : [])
    expect(await readSentReply('viewer', key, signal)).toBeNull()
  }
  vi.mocked(visibleMessageRows).mockResolvedValueOnce([reply])
  expect(await readSentReply('viewer', key, signal)).toBeNull()
})

it('keeps a failed read separate from a confirmed missing message', async () => {
  vi.mocked(readAuthorizedReplyPreviews).mockRejectedValueOnce(new Error('Offline'))
  await expect(readSentReply('viewer', key, signal)).rejects.toThrow('Offline')
})

it('shares one viewer read across visible sends and isolates cancellation', async () => {
  const first = new AbortController()
  const both = Promise.allSettled([
    readSentReply('viewer', { ...key, messageId: 'other' }, first.signal),
    readSentReply('viewer', key, signal),
  ])
  first.abort()
  const result = await both
  expect(result[0]?.status).toBe('rejected')
  expect(result[1]).toMatchObject({ status: 'fulfilled', value: { content: 'Alpha' } })
  expect(readAuthorizedReplyPreviews).toHaveBeenCalledExactlyOnceWith(['other', key.messageId], 'viewer', expect.any(AbortSignal))
})

it('keeps simultaneous viewers in separate reads', async () => {
  await Promise.all([readSentReply('alice', key, signal), readSentReply('bob', key, signal)])
  expect(vi.mocked(readAuthorizedReplyPreviews).mock.calls.map(call => call[1])).toEqual(['alice', 'bob'])
})
