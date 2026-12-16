// @vitest-environment jsdom
// A chat banner is decided by the server's call rows: an @ of me, @all, a reply to me, any message of a direct
// conversation's other side — not by reading the message again on this device.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createChatNotificationPayload, shouldNotify, type MessageArrival } from '@gugu/core/shared/ui/notificationModels'
import type { ChatItem } from '@gugu/core/shared/types/chat'

const { showNotification, readChatNotifications } = vi.hoisted(() => ({
  showNotification: vi.fn<(payload: { body: string }) => Promise<void>>().mockResolvedValue(undefined),
  readChatNotifications: vi.fn<(accountId: string, chatIds: string[]) => Promise<void>>().mockResolvedValue(undefined),
}))
vi.mock('../../../apps/desktop/src/platform', () => ({ platform: { capabilities: { notifications: true }, showNotification, readChatNotifications } }))
const { createAlertClaims, createCardReads, notify } = await import('../../../apps/desktop/src/lib/sync/alerts')
beforeEach(() => { showNotification.mockClear(); readChatNotifications.mockClear() })

const chat = (over: Partial<ChatItem> = {}) => ({ id: 'c-1', kind: 'group', is_muted: false, last_read_seq: 4, ...over }) as ChatItem
const arrival = (over: Partial<MessageArrival> = {}): MessageArrival => ({ id: 'm', chat_id: 'c-1', seq: 5, sender_user_id: 'peer',
  created_at: 'x', content_type: 'text', client_message_id: null, preview: 'hi', send_group_id: null, send_group_size: null, calls: true, ...over })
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
})

describe('a chat banner\'s title', () => {
  it('a direct conversation is titled with the other person, as the list names them; an alias of mine wins', () => {
    expect(createChatNotificationPayload(chat({ kind: 'dm', name: undefined }), 'Gugu', 'smoke-b').title).toBe('smoke-b')
    expect(createChatNotificationPayload(chat({ kind: 'dm', name: undefined, peer_alias: 'Bee' }), 'Gugu', 'smoke-b').title).toBe('Bee')
    expect(createChatNotificationPayload(chat({ kind: 'dm', name: undefined }), 'Gugu', null).title).toBe('Gugu')
    expect(createChatNotificationPayload(chat({ name: 'Long group' }), 'Gugu').title).toBe('Long group')
  })
})

// #4493's cases, moved back (Q880): what a banner was given for is the message, or the send, not the highest seq.
describe('delivery of chat notifications', () => {
  const deliver = (claim: ReturnType<typeof createAlertClaims>, message: MessageArrival, row = chat(), accountId = 'me') =>
    notify(message, row, { accountId, claim, settings: { chatMessages: true, chatSound: true }, peerName: null, onScreen: () => false, isCurrent: () => true })

  it('shows each distinct message once even with simultaneous or out-of-order replay', async () => {
    const claim = createAlertClaims()
    const first = arrival()
    const second = arrival({ id: 'other', seq: 6, preview: 'second' })
    await Promise.all([deliver(claim, second), deliver(claim, first), deliver(claim, first), deliver(claim, second)])
    expect(showNotification.mock.calls.map(([payload]) => payload.body)).toEqual(['second', 'hi'])
  })

  it('keeps a grouped send together and lets a second signed-in account notify independently', async () => {
    const claim = createAlertClaims()
    const grouped = arrival({ send_group_id: 'batch', send_group_size: 2 })
    await deliver(claim, grouped)
    await deliver(claim, { ...grouped, id: 'part-2', seq: 6 }, chat({ last_read_seq: 5 }))
    await deliver(createAlertClaims(), grouped, chat(), 'another-member')
    expect(showNotification).toHaveBeenCalledTimes(2)
  })

  it('only claims eligible arrivals: one that came muted does not take the place of the same one when it may ring', async () => {
    const claim = createAlertClaims()
    const message = arrival({ id: 'late' })
    await deliver(claim, message, chat({ is_muted: true }))
    await deliver(claim, message)
    await deliver(claim, message)
    expect(showNotification).toHaveBeenCalledTimes(1)
  })

  it('Q880: a send\'s first file muted, a later one of it may still ring once', async () => {
    const claim = createAlertClaims()
    const part = (id: string, seq: number) => arrival({ id, seq, send_group_id: 'A', send_group_size: 3 })
    await deliver(claim, part('a1', 5), chat({ is_muted: true }))
    await deliver(claim, part('a2', 6))
    await deliver(claim, part('a3', 7))
    expect(showNotification).toHaveBeenCalledTimes(1)
  })
})

// Android's message card counts a conversation until it is read; the list says when, for reads here and on other devices.
describe('the message card is told of reads', () => {
  const row = (id: string, unread: boolean) => ({ id, first_unread: unread ? { id: `${id}-m`, seq: 1 } : null }) as unknown as ChatItem

  it('first every read conversation (the card may count ones from before this run), then each that goes from unread to read', () => {
    const reads = createCardReads('me')
    reads([row('a', true), row('b', false), row('c', true)])
    expect(readChatNotifications).toHaveBeenLastCalledWith('me', ['b'])
    readChatNotifications.mockClear()
    reads([row('a', true), row('b', false), row('c', true)])
    expect(readChatNotifications).not.toHaveBeenCalled()
    reads([row('a', false), row('b', false), row('c', true), row('d', false)])
    expect(readChatNotifications).toHaveBeenCalledExactlyOnceWith('me', ['a'])
  })

  it('says nothing while every conversation is unread or stays read', () => {
    const reads = createCardReads('me')
    reads([row('a', true)])
    reads([row('a', true), row('b', false)])
    expect(readChatNotifications).not.toHaveBeenCalled()
  })
})
