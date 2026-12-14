import { describe, expect, it } from 'vitest'
import type { TFunction } from 'i18next'
import type { FriendRequest } from '@gugu/core/shared/types/contacts'
import { friendRequestNotification, type FriendRequestEntry } from '@/lib/messages/requestHistory'

const t = ((key: string, params?: Record<string, string>) => params?.name ? `${key}(${params.name})` : key) as unknown as TFunction<'contacts'>
const person = (id: string, type: 'human' | 'agent' = 'human') => ({ id, display_name: `Name ${id}`, type }) as FriendRequest['sender']
const received = (overrides: Partial<FriendRequest> = {}): FriendRequestEntry => ({
  direction: 'received',
  request: { id: 'r1', sender_id: 'ann', receiver_id: 'me', sender: person('ann'), receiver: person('me'), message: 'hi', status: 'pending', created_at: '2026-12-14T10:00:00Z', ...overrides },
})

describe('a received friend request as a row of the bell', () => {
  it('says who and the same words 「新的请求」 says, waits on me, and opens the Friends tab', () => {
    expect(friendRequestNotification(received(), t)).toEqual({
      requestId: 'r1', at: Date.parse('2026-12-14T10:00:00Z'), title: 'Name ann', detail: 'friendRequests.wantsContact', outcome: null, tab: 'f',
    })
  })
  it('opens the Agents tab when it asks for my agent, or an agent asks', () => {
    expect(friendRequestNotification(received({ receiver: person('bot', 'agent') }), t)).toMatchObject({ detail: 'friendRequests.addAgent(Name bot)', tab: 'a' })
    expect(friendRequestNotification(received({ sender: person('bot', 'agent') }), t)).toMatchObject({ detail: 'friendRequests.agentJoin', tab: 'a' })
  })
  it('answered: the status 「新的请求」 shows', () => {
    expect(friendRequestNotification(received({ status: 'accepted' }), t).outcome).toBe('friendRequests.statusAdded')
    expect(friendRequestNotification(received({ status: 'rejected' }), t).outcome).toBe('friendRequests.statusIgnored')
  })
})
