// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import type { ChatItem, ChatMessagePosition } from '@gugu/core/shared/types/chat'
import { chat } from '../../../support/testHarness'

const writeRead = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock('../../../../apps/desktop/src/lib/readWriter', async (actual) => ({
  ...(await actual<typeof import('../../../../apps/desktop/src/lib/readWriter')>()),
  writeRead,
}))
const { advanceSeenReadWatermark } = await import('../../../../apps/desktop/src/store/chatRealtimeMutations')

const at = (seq: number): ChatMessagePosition => ({ message_id: `m${seq}`, seq })

// A topic already read to seq 8 gets an @ at seq 9 while it is on screen in the background; the person comes back.
function seen(tailConfirmed: boolean, seenSeq = 9): Partial<ChatItem> {
  const topic = chat({ id: 'topic-1', kind: 'topic', last_read_seq: 8, next_message_seq: 10, read_state_version: 8, first_unread: at(9), calls: 1, first_call: at(9) })
  let patch: Partial<ChatItem> = {}
  advanceSeenReadWatermark([topic], topic.id, seenSeq, (_, partial) => { patch = partial }, tailConfirmed)
  return patch
}

describe('advanceSeenReadWatermark', () => {
  it('clears a room chat locally when its window is confirmed at the tail and the last message is seen', () => {
    expect(seen(true)).toMatchObject({ last_read_seq: 9, first_unread: null, calls: 0, first_call: null })
    expect(writeRead).toHaveBeenLastCalledWith({ kind: 'main', chatId: 'topic-1', seq: 9 })
  })

  it('keeps the server counts when the window is not at the tail', () => {
    expect(seen(false)).toMatchObject({ last_read_seq: 9, first_unread: at(9), calls: 1, first_call: at(9) })
  })

  it('keeps the counts when a message before the tail is seen, even at the tail of the window', () => {
    const topic = chat({ id: 'topic-1', kind: 'topic', last_read_seq: 7, next_message_seq: 10, read_state_version: 7, first_unread: at(8), calls: 2, first_call: at(8) })
    let patch: Partial<ChatItem> = {}
    advanceSeenReadWatermark([topic], topic.id, 8, (_, partial) => { patch = partial }, true)
    expect(patch).toMatchObject({ last_read_seq: 8 })
    expect(patch).not.toHaveProperty('first_unread')
    expect(patch).not.toHaveProperty('calls')
    expect(patch).not.toHaveProperty('first_call')
  })
})
