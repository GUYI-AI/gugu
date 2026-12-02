import { describe, expect, it } from 'vitest'
import type { ChatMessagePosition } from '@gugu/core/shared/types/chat'
import { mergeFetchedChatsPreservingActiveLocal } from '@gugu/core/shared/ui/chatModels'
import { chat } from '../../../support/testHarness'

const unread = { message_id: 'next', seq: 13 } satisfies ChatMessagePosition

describe('mergeFetchedChatsPreservingActiveLocal', () => {
  it('keeps a locally newer read tuple and resolved peer on a fetched inactive direct row', () => {
    const fetched = Object.freeze(chat({
      peer_user_id: null, last_read_seq: 9,
      read_state_version: 2, calls: 8, first_unread: null,
    }))
    const local = Object.freeze(chat({
      peer_user_id: 'known-peer', last_read_seq: 12,
      read_state_version: 3, calls: 2, first_unread: unread,
    }))

    const [merged] = mergeFetchedChatsPreservingActiveLocal([fetched], [local], 'different-chat')
    expect(merged).toMatchObject({
      peer_user_id: 'known-peer', last_read_seq: 12,
      read_state_version: 3, calls: 2,
    })
    expect(merged?.first_unread).toBe(unread)
  })

  it('uses the server unread tuple when its cursor has caught up', () => {
    const serverPosition = { message_id: 'server-next', seq: 13 }
    const fetched = chat({
      last_read_seq: 12,
      read_state_version: 2, calls: 4, first_unread: serverPosition,
    })
    const local = chat({
      last_read_seq: 12,
      read_state_version: 5, calls: 2, first_unread: unread,
    })

    const [merged] = mergeFetchedChatsPreservingActiveLocal([fetched], [local], null)
    expect(merged).toMatchObject({ read_state_version: 2, calls: 4 })
    expect(merged?.first_unread).toBe(serverPosition)
  })

  it('keeps a higher local cursor for the active unversioned row only', () => {
    const fetched = [
      chat({ id: 'active', last_read_seq: 8, calls: 7 }),
      chat({ id: 'other', last_read_seq: 8, calls: 7 }),
    ]
    const local = [
      chat({ id: 'active', last_read_seq: 12, calls: 2 }),
      chat({ id: 'other', last_read_seq: 12, calls: 2 }),
    ]

    const [active, other] = mergeFetchedChatsPreservingActiveLocal(fetched, local, 'active')
    expect(active).toMatchObject({ last_read_seq: 12, calls: 2, read_state_version: 0 })
    expect(other).toMatchObject({ last_read_seq: 8, calls: 7 })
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
