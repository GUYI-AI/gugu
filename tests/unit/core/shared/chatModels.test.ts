import { describe, expect, it } from 'vitest'
import type { ChatUnreadLocator } from '@gugu/core/shared/types/chat'
import { mergeFetchedChatsPreservingActiveLocal } from '@gugu/core/shared/ui/chatModels'
import { chat } from '../../../support/testHarness'

const unread = {
  stream_id: 'main:chat-1', stream_kind: 'main', thread_root_id: null,
  message_id: 'next', message_seq: 13, unread_count: 2, addressed_count: 0,
  cursor_seq: 12, version: 1, is_marked_unread: true,
} satisfies ChatUnreadLocator

describe('mergeFetchedChatsPreservingActiveLocal', () => {
  it('keeps a locally newer read tuple and resolved peer on a fetched inactive direct row', () => {
    const fetched = Object.freeze(chat({
      peer_user_id: null, last_read_seq: 9, is_marked_unread: false,
      read_state_version: 2, unread_count: 8, unread_locator: null,
    }))
    const local = Object.freeze(chat({
      peer_user_id: 'known-peer', last_read_seq: 12, is_marked_unread: true,
      read_state_version: 3, unread_count: 2, unread_locator: unread,
    }))

    const [merged] = mergeFetchedChatsPreservingActiveLocal([fetched], [local], 'different-chat')
    expect(merged).toMatchObject({
      peer_user_id: 'known-peer', last_read_seq: 12, is_marked_unread: true,
      read_state_version: 3, unread_count: 2,
    })
    expect(merged?.unread_locator).toBe(unread)
  })

  it('uses the server unread tuple when its cursor and manual bit have caught up', () => {
    const serverLocator = { ...unread, unread_count: 4 }
    const fetched = chat({
      last_read_seq: 12, is_marked_unread: true,
      read_state_version: 2, unread_count: 4, unread_locator: serverLocator,
    })
    const local = chat({
      last_read_seq: 12, is_marked_unread: true,
      read_state_version: 5, unread_count: 2, unread_locator: unread,
    })

    const [merged] = mergeFetchedChatsPreservingActiveLocal([fetched], [local], null)
    expect(merged).toMatchObject({ read_state_version: 2, unread_count: 4 })
    expect(merged?.unread_locator).toBe(serverLocator)
  })

  it('keeps a higher local cursor for the active unversioned row only', () => {
    const fetched = [
      chat({ id: 'active', last_read_seq: 8, unread_count: 7 }),
      chat({ id: 'other', last_read_seq: 8, unread_count: 7 }),
    ]
    const local = [
      chat({ id: 'active', last_read_seq: 12, unread_count: 2 }),
      chat({ id: 'other', last_read_seq: 12, unread_count: 2 }),
    ]

    const [active, other] = mergeFetchedChatsPreservingActiveLocal(fetched, local, 'active')
    expect(active).toMatchObject({ last_read_seq: 12, unread_count: 2, is_marked_unread: false, read_state_version: 0 })
    expect(other).toMatchObject({ last_read_seq: 8, unread_count: 7 })
  })

  it('retains a missing active row by identity unless the caller opts out', () => {
    const active = chat({ id: 'active' })
    const fetched = chat({ id: 'other' })

    const merged = mergeFetchedChatsPreservingActiveLocal([fetched], [active, fetched], 'active')
    expect(merged).toHaveLength(2)
    expect(merged[0]).toBe(active)
    expect(merged[1]).toBe(fetched)
    expect(mergeFetchedChatsPreservingActiveLocal([fetched], [active, fetched], 'active', {
      preserveMissingActive: false,
    })).toEqual([fetched])
  })
})
