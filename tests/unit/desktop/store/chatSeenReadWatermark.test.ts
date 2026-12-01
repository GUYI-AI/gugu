// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import type { ChatItem, ChatUnreadLocator } from '@gugu/core/shared/types/chat'
import { chat } from '../../../support/testHarness'

const writeRead = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock('../../../../apps/desktop/src/lib/readWriter', async (actual) => ({
  ...(await actual<typeof import('../../../../apps/desktop/src/lib/readWriter')>()),
  writeRead,
}))
const { advanceSeenReadWatermark } = await import('../../../../apps/desktop/src/store/chatRealtimeMutations')

const locator = (seq: number): ChatUnreadLocator => ({
  stream_id: 'main:topic-1', stream_kind: 'main', thread_root_id: null, message_id: `m${seq}`, message_seq: seq,
  unread_count: 1, addressed_count: 1, first_addressed_message_id: `m${seq}`, first_addressed_seq: seq,
  cursor_seq: seq - 1, version: 1, is_marked_unread: false,
})

// A topic already read to seq 8 gets an @ at seq 9 while it is on screen in the background; the person comes back.
function seen(tailConfirmed: boolean, seenSeq = 9): Partial<ChatItem> {
  const topic = chat({ id: 'topic-1', kind: 'topic', last_read_seq: 8, next_message_seq: 10, read_state_version: 8, unread_count: 1, unread_locator: locator(9) })
  let patch: Partial<ChatItem> = {}
  advanceSeenReadWatermark([topic], topic.id, seenSeq, (_, partial) => { patch = partial }, tailConfirmed)
  return patch
}

describe('advanceSeenReadWatermark', () => {
  it('clears a room chat locally when its window is confirmed at the tail and the last message is seen', () => {
    expect(seen(true)).toMatchObject({ last_read_seq: 9, unread_count: 0, unread_locator: null })
    expect(writeRead).toHaveBeenLastCalledWith({ kind: 'main', chatId: 'topic-1', seq: 9 })
  })

  it('keeps the server counts until its read revision when the window is not at the tail', () => {
    expect(seen(false)).toMatchObject({ last_read_seq: 9, unread_count: 1, unread_locator: locator(9) })
  })

  it('keeps the counts when a message before the tail is seen, even at the tail of the window', () => {
    const topic = chat({ id: 'topic-1', kind: 'topic', last_read_seq: 7, next_message_seq: 10, read_state_version: 7, unread_count: 2, unread_locator: locator(8) })
    let patch: Partial<ChatItem> = {}
    advanceSeenReadWatermark([topic], topic.id, 8, (_, partial) => { patch = partial }, true)
    expect(patch).toMatchObject({ last_read_seq: 8 })
    expect(patch).not.toHaveProperty('unread_count')
    expect(patch).not.toHaveProperty('unread_locator')
  })
})
