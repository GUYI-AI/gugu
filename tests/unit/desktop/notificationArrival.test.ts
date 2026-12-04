// @vitest-environment jsdom
// A chat banner is decided by the server's call rows: an @ of me, @all, a reply to me, any message of a direct
// conversation's other side — not by reading the message again on this device.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createChatNotificationPayload, shouldNotify, type MessageArrival } from '@gugu/core/shared/ui/notificationModels'
import type { ChatItem } from '@gugu/core/shared/types/chat'

import { createNotificationHistory, notifyForArrival } from '../../../apps/desktop/src/store/chatListProjection'

const { showNotification } = vi.hoisted(() => ({ showNotification: vi.fn<(payload: { body: string }) => Promise<void>>().mockResolvedValue(undefined) }))
vi.mock('../../../apps/desktop/src/platform', () => ({ platform: { capabilities: { notifications: true }, showNotification } }))
beforeEach(() => showNotification.mockClear())

const chat = (over: Partial<ChatItem> = {}) => ({ id: 'c-1', kind: 'group', is_muted: false, last_read_seq: 4, ...over }) as ChatItem
const arrival = (over: Partial<MessageArrival> = {}): MessageArrival => ({ id: 'm', chat_id: 'c-1', seq: 5, sender_user_id: 'peer',
  created_at: 'x', content_type: 'text', client_message_id: null, preview: 'hi', send_group_id: null, send_group_size: null, thread: false, calls: true, ...over })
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
  it('a thread reply has no read position of its own: the main line\'s does not silence it', () => {
    expect(decide(chat({ last_read_seq: 9 }), arrival({ thread: true }))).toBe(true)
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
  const deliver = (claimNotification: ReturnType<typeof createNotificationHistory>, message: MessageArrival, row = chat(), accountId = 'me') =>
    notifyForArrival(accountId, row, message, { claimNotification, onScreen: () => false, notificationsEnabled: true, soundEnabled: true })

  it('shows each distinct message once even with simultaneous or out-of-order replay', async () => {
    const claim = createNotificationHistory()
    const first = arrival()
    const second = arrival({ id: 'other', seq: 6, preview: 'second' })
    await Promise.all([deliver(claim, second), deliver(claim, first), deliver(claim, first), deliver(claim, second)])
    expect(showNotification.mock.calls.map(([payload]) => payload.body)).toEqual(['second', 'hi'])
  })

  it('keeps a grouped send together and lets a second signed-in account notify independently', async () => {
    const claim = createNotificationHistory()
    const grouped = arrival({ send_group_id: 'batch', send_group_size: 2 })
    await deliver(claim, grouped)
    await deliver(claim, { ...grouped, id: 'part-2', seq: 6 }, chat({ last_read_seq: 5 }))
    await deliver(createNotificationHistory(), grouped, chat(), 'another-member')
    expect(showNotification).toHaveBeenCalledTimes(2)
  })

  it('only claims eligible arrivals and keeps thread replies independent of the main read position', async () => {
    const claim = createNotificationHistory()
    const thread = arrival({ id: 'thread-message', thread: true })
    await deliver(claim, thread, chat({ is_muted: true }))
    await deliver(claim, thread)
    await deliver(claim, thread, chat({ last_read_seq: 10 }))
    expect(showNotification).toHaveBeenCalledTimes(1)
  })
})
