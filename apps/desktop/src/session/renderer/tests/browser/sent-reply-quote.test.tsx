import { beforeEach, expect, it, vi } from 'vitest'
import { message } from '../../../../../../../tests/support/testHarness'
import { readSentReply } from '@/components/chat/useMessageReference'
import { readAuthorizedMessageById } from '@/lib/chat'
import { visibleMessageRows } from '@/lib/messageIngest'

vi.mock('@/lib/chat', async original => ({ ...await original<object>(), readAuthorizedMessageById: vi.fn() }))
vi.mock('@/lib/messageIngest', async original => ({ ...await original<object>(), visibleMessageRows: vi.fn() }))
const signal = new AbortController().signal
const key = { chatId: 'topic-a', messageId: 'sent-a' }
const reply = message({ id: 'sent-a', chat_id: 'topic-a', reply_to_message_id: 'original-a', reply_to_content: 'Alpha' })
beforeEach(() => {
  vi.mocked(readAuthorizedMessageById).mockReset().mockResolvedValue(reply)
  vi.mocked(visibleMessageRows).mockReset().mockImplementation(async (_account, rows) => rows)
})

it('reads the actual outgoing message as the viewer, never a bare sequence shared by two topics', async () => {
  expect(await readSentReply('viewer', key, signal)).toMatchObject({ id: 'original-a', content: 'Alpha' })
  expect(readAuthorizedMessageById).toHaveBeenCalledWith('sent-a', 'viewer', signal)
  expect(await readSentReply('viewer', { ...key, chatId: 'topic-b' }, signal)).toBeNull()
  vi.mocked(readAuthorizedMessageById).mockResolvedValueOnce(message({ id: 'sent-b', chat_id: 'topic-b',
    reply_to_message_id: 'original-b', reply_to_content: 'Beta' }))
  expect(await readSentReply('viewer', { chatId: 'topic-b', messageId: 'sent-b' }, signal)).toMatchObject({ id: 'original-b', content: 'Beta' })
})

it('does not redisplay past words across denial, withdrawal, or a local tombstone', async () => {
  for (const row of [null, { ...reply, retracted_at: '2026-12-21' }, { ...reply, reply_to_content: null }]) {
    vi.mocked(readAuthorizedMessageById).mockResolvedValueOnce(row)
    expect(await readSentReply('viewer', key, signal)).toBeNull()
  }
  vi.mocked(visibleMessageRows).mockResolvedValueOnce([reply])
  expect(await readSentReply('viewer', key, signal)).toBeNull()
})

it('keeps a failed read separate from a confirmed missing message', async () => {
  vi.mocked(readAuthorizedMessageById).mockRejectedValueOnce(new Error('Offline'))
  await expect(readSentReply('viewer', key, signal)).rejects.toThrow('Offline')
})
