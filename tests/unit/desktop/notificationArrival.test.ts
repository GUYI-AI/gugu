// @vitest-environment jsdom
// A chat banner is decided by the server's call rows: an @ of me, @all, a reply to me, any message of a direct
// conversation's other side — not by reading the message again on this device.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createChatNotificationPayload, shouldNotify, type MessageArrival } from '@gugu/core/shared/ui/notificationModels'
import type { ChatItem } from '@gugu/core/shared/types/chat'

import { notifyForArrival } from '../../../apps/desktop/src/store/chatListProjection'

const { showNotification } = vi.hoisted(() => ({ showNotification: vi.fn<(payload: { body: string }) => Promise<void>>().mockResolvedValue(undefined) }))
vi.mock('../../../apps/desktop/src/platform', () => ({ platform: { capabilities: { notifications: true }, showNotification } }))
beforeEach(() => showNotification.mockClear())

const chat = (over: Partial<ChatItem> = {}) => ({ id: 'c-1', kind: 'group', is_muted: false, last_read_seq: 4, ...over }) as ChatItem
const arrival = (over: Partial<MessageArrival> = {}): MessageArrival => ({ id: 'm', chat_id: 'c-1', seq: 5, sender_user_id: 'peer',
  created_at: 'x', content_type: 'text', client_message_id: null, preview: 'hi', send_group_id: null, send_group_size: null, sameSend: false, calls: true, ...over })
const decide = (c: ChatItem, a: MessageArrival, onScreen = false) => shouldNotify({ kind: 'message', chat: c, message: a, accountId: 'me' }, { enabled: true, onScreen })

describe('a chat banner from an arrival', () => {
  it('rings for a message that calls me, in a group or a direct conversation alike', () => {
    expect(decide(chat(), arrival())).toBe(true)
    expect(decide(chat({ kind: 'dm' }), arrival())).toBe(true)
  })
  it('stays quiet for a group message that calls no one, my own, a muted or already read one, or one on screen', () => {
    expect(decide(chat(), arrival({ calls: false }))).toBe(false)
    expect(decide(chat(), arrival({ sender_user_id: 'me' }))).toBe(false)
    expect(decide(chat({ is_muted: true }), arrival())).toBe(false)
    expect(decide(chat({ last_read_seq: 5 }), arrival())).toBe(false)
    expect(decide(chat(), arrival(), true)).toBe(false)
  })
  // The mark says a push is new to this device, not that I have not read it: a late push below my read position (a fresh
  // start's read already put it at 10) is announced, and rings nothing.
  it('a late push below what I have read rings nothing', () => {
    expect(decide(chat({ last_read_seq: 10 }), arrival({ seq: 7 }))).toBe(false)
  })
  it('a later file of a send already announced rings no second banner', () => {
    expect(decide(chat(), arrival({ seq: 6, send_group_id: 'batch', sameSend: true }))).toBe(false)
  })
})

describe('a chat banner\'s title', () => {
  it('a direct conversation is titled with the other person, as the list names them; an alias of mine wins', () => {
    expect(createChatNotificationPayload(chat({ kind: 'dm', name: undefined }), 'Gugu', 'smoke-b').title).toBe('smoke-b')
    expect(createChatNotificationPayload(chat({ kind: 'dm', name: undefined, peer_alias: 'Bee' }), 'Gugu', 'smoke-b').title).toBe('Bee')
    expect(createChatNotificationPayload(chat({ kind: 'dm', name: undefined }), 'Gugu', null).title).toBe('Gugu')
    expect(createChatNotificationPayload(chat({ name: 'Long group' }), 'Gugu').title).toBe('Long group')
  })
})

describe('delivery of chat notifications', () => {
  // Which arrivals are new is the projection's mark (@@@announced-mark); the exit shows what passes shouldNotify.
  it('shows a banner for an arrival that calls me, and none for one that does not', async () => {
    const deliver = (message: MessageArrival) => notifyForArrival('me', chat(), message, { onScreen: () => false, notificationsEnabled: true, soundEnabled: true })
    await deliver(arrival())
    await deliver(arrival({ id: 'quiet', seq: 6, calls: false }))
    expect(showNotification.mock.calls.map(([payload]) => payload.body)).toEqual(['hi'])
  })
})
