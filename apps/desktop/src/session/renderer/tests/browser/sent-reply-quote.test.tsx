import { beforeEach, expect, it, vi } from 'vitest'
import { createReactHarness, message } from '../../../../../../../tests/support/testHarness'
import { act } from 'react'
import { SentReplyQuote } from '@/components/chat/SentReplyQuote'
import { announceRosterChanges } from '@/lib/rosterChanges'
import { publishChatSummaries } from '@/lib/chatSummariesBridge'
import { observeReferenceAccess, readSentReply } from '@/components/chat/useMessageReference'
import { readAuthorizedReplyPreviews } from '@/lib/chat'
import { confirmRejoinedView } from '@/lib/conversationReads'
import { visibleMessageRows } from '@/lib/messageIngest'

vi.mock('@/components/chat/useMessageReference', async original => ({
  ...await original<object>(), useSentReply: () => ({ id: 'original-a', sender: 'author', content: 'Alpha' }),
}))
vi.mock('@/lib/chat', async original => ({ ...await original<object>(), readAuthorizedReplyPreviews: vi.fn() }))
vi.mock('@/lib/conversationReads', async original => ({ ...await original<object>(), confirmRejoinedView: vi.fn() }))
vi.mock('@/lib/messageIngest', async original => ({ ...await original<object>(), visibleMessageRows: vi.fn() }))
const signal = new AbortController().signal
const key = { chatId: 'topic-a', messageId: 'sent-a' }
const reply = message({ id: 'sent-a', chat_id: 'topic-a', reply_to_message_id: 'original-a', reply_to_content: 'Alpha' })
beforeEach(() => {
  vi.mocked(confirmRejoinedView).mockReset().mockResolvedValue(false)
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

it('draws a late sender from the host directory and remeasures on rename', async () => {
  const harness = createReactHarness()
  const onLine = vi.fn(), ensure = vi.fn(), listeners = new Set<() => void>()
  let directory = {}
  vi.stubGlobal('__GUGU_IDENTITY_DIRECTORY__', {
    getSnapshot: () => directory, ensure,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) },
  })
  try {
    await harness.render(<SentReplyQuote {...key} label="Open" onLine={onLine} />)
    expect(ensure).toHaveBeenCalledWith(['author'])
    for (const name of ['Reader', 'Renamed reader']) {
      await act(async () => {
        directory = { author: { display_name: name } }
        for (const notify of listeners) notify()
      })
      expect(onLine).toHaveBeenLastCalledWith({ sender: name, text: 'Alpha' })
    }
  } finally { harness.cleanup(); vi.unstubAllGlobals() }
})

it('invalidates topic quotes on a parent departure even without a topic roster event', () => {
  const reset = vi.fn(), refresh = vi.fn()
  const group = { id: 'group', kind: 'group', first_unread: null, calls: 0 }
  const topic = { ...group, id: 'topic', kind: 'topic', source_chat_id: 'group' }
  vi.stubGlobal('__GUGU_CHAT_SUMMARIES__', new Map())
  publishChatSummaries([group, topic])
  const stop = observeReferenceAccess('topic', reset, refresh)
  try {
    publishChatSummaries([{ ...group, name: 'New name' }, topic])
    announceRosterChanges('viewer', [{ chatId: 'unrelated', memberId: 'viewer', left: true }])
    expect(refresh).not.toHaveBeenCalled()
    announceRosterChanges('viewer', [{ chatId: 'group', memberId: 'other', left: false }])
    announceRosterChanges('viewer', [{ chatId: 'topic', memberId: 'other', left: true }])
    expect(refresh).toHaveBeenCalledTimes(2)
    expect(reset).not.toHaveBeenCalled()
    announceRosterChanges('viewer', [{ chatId: 'group', memberId: 'viewer', left: true }])
    expect(reset).toHaveBeenCalledTimes(1)
    publishChatSummaries([topic])
    expect(reset).toHaveBeenCalledTimes(2)
    publishChatSummaries([])
    expect(reset).toHaveBeenCalledTimes(3)
    publishChatSummaries([group, topic])
    expect(refresh).toHaveBeenCalledTimes(3)
    expect(reset).toHaveBeenCalledTimes(3)
  } finally { stop(); vi.unstubAllGlobals() }
})

it('confirms a rejoined conversation once and still honors an individually hidden original', async () => {
  vi.stubGlobal('__GUGU_CHAT_SUMMARIES__', new Map([[key.chatId, { kind: 'topic' }]]))
  try {
    vi.mocked(confirmRejoinedView).mockResolvedValue(true)
    vi.mocked(visibleMessageRows).mockResolvedValueOnce([])
    const pair = await Promise.all([readSentReply('viewer', key, signal), readSentReply('viewer', key, signal)])
    expect(pair.map(value => value?.content)).toEqual(['Alpha', 'Alpha'])
    expect(confirmRejoinedView).toHaveBeenCalledExactlyOnceWith('viewer', key.chatId, expect.any(AbortSignal))
    vi.mocked(visibleMessageRows).mockResolvedValueOnce([]).mockResolvedValueOnce([reply])
    expect(await readSentReply('viewer', key, signal)).toBeNull()
    vi.mocked(confirmRejoinedView).mockResolvedValue(false)
    vi.mocked(visibleMessageRows).mockResolvedValueOnce([reply])
    expect(await readSentReply('viewer', key, signal)).toBeNull()
    expect(confirmRejoinedView).toHaveBeenCalledTimes(3)
  } finally { vi.unstubAllGlobals() }
})

it('does not recover from a failed access confirmation by showing the preview', async () => {
  vi.stubGlobal('__GUGU_CHAT_SUMMARIES__', new Map([[key.chatId, { kind: 'topic' }]]))
  try {
    vi.mocked(visibleMessageRows).mockResolvedValueOnce([])
    vi.mocked(confirmRejoinedView).mockRejectedValueOnce(new Error('Membership changed'))
    await expect(readSentReply('viewer', key, signal)).rejects.toThrow('Membership changed')
  } finally { vi.unstubAllGlobals() }
})
