// @vitest-environment jsdom
// A chat banner is decided by the server's call rows: an @ of me, @all, a reply to me, any message of a direct
// conversation's other side — not by reading the message again on this device.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createChatNotificationPayload, shouldNotify, type MessageArrival } from '@gugu/core/shared/ui/notificationModels'
import type { ChatItem } from '@gugu/core/shared/types/chat'

const { showNotification, readChatNotifications, listChatNotifications } = vi.hoisted(() => ({
  showNotification: vi.fn<(payload: { body: string }) => Promise<void>>().mockResolvedValue(undefined),
  readChatNotifications: vi.fn<(accountId: string, chatIds: string[], nothingUnread: boolean) => Promise<void>>().mockResolvedValue(undefined),
  listChatNotifications: vi.fn<(accountId: string, conversations: unknown[]) => Promise<void>>().mockResolvedValue(undefined),
}))
vi.mock('../../../apps/desktop/src/platform', () => ({ platform: { capabilities: { notifications: true }, showNotification, readChatNotifications, listChatNotifications } }))
const { createAlertClaims, createCardListing, createCardReads, listedSince, notify } = await import('../../../apps/desktop/src/lib/sync/alerts')
const { presentChatMessage } = await import('../../../apps/desktop/src/lib/chatNotificationPresentation')
beforeEach(() => { showNotification.mockClear(); readChatNotifications.mockClear(); listChatNotifications.mockClear() })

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

describe('the author a chat notification names', () => {
  const present = (alias: string | null) => presentChatMessage({ accountId: 'me', chat: chat({ name: 'Team' }), title: 'Team', unknownAuthorName: 'A member',
    message: { id: 'm', created_at: '2026-12-16T10:00:00Z', sender_user_id: 'peer' } }, {
    identity: async () => ({ id: 'peer', type: 'human', display_name: 'Lin Qing', avatar: null }) as never,
    alias: async () => alias, userFace: async () => null, groupFace: async () => null,
  }, 1000)

  it('is named as I call them, and by their own name when I gave none', async () => {
    expect((await present('Boss')).presentation.author.name).toBe('Boss')
    expect((await present(null)).presentation.author.name).toBe('Lin Qing')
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

  it('says the words of a text message, a notice from the support identity included', async () => {
    await deliver(createAlertClaims(), arrival({ client_message_id: 'support-notice:m:credits:5:grant' }))
    expect(showNotification.mock.calls.map(([payload]) => payload.body)).toEqual(['hi'])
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
    expect(readChatNotifications).toHaveBeenLastCalledWith('me', ['b'], false)
    readChatNotifications.mockClear()
    reads([row('a', true), row('b', false), row('c', true)])
    expect(readChatNotifications).not.toHaveBeenCalled()
    reads([row('a', false), row('b', false), row('c', true), row('d', false)])
    expect(readChatNotifications).toHaveBeenCalledExactlyOnceWith('me', ['a'], false)
  })

  // A conversation that left my list has no row to be read in; left on the card it stays the one a tap opens.
  it('takes off a conversation that is no longer in my list, whether it left now or while the app was not running', () => {
    const reads = createCardReads('me', ['gone-while-away', 'a'])
    reads([row('a', true), row('b', true)])
    expect(readChatNotifications).toHaveBeenLastCalledWith('me', ['gone-while-away'], false)
    readChatNotifications.mockClear()
    reads([row('a', true)])
    expect(readChatNotifications).toHaveBeenCalledExactlyOnceWith('me', ['b'], false)
    readChatNotifications.mockClear()
    reads([row('a', true)])
    expect(readChatNotifications).not.toHaveBeenCalled()
  })

  // Rule 4 (and no stored list): with nothing of mine unread, the card goes, the push service's too; said once each time.
  it('says when nothing is unread, once each time it becomes so, muted conversations aside', () => {
    const reads = createCardReads('me')
    reads([row('a', false), { ...row('m', true), is_muted: true }])
    expect(readChatNotifications).toHaveBeenCalledExactlyOnceWith('me', ['a'], true)
    readChatNotifications.mockClear()
    reads([row('a', false), { ...row('m', true), is_muted: true }])
    expect(readChatNotifications).not.toHaveBeenCalled()
    reads([row('a', true)])
    reads([row('a', false)])
    expect(readChatNotifications).toHaveBeenLastCalledWith('me', ['a'], true)
  })

  it('says nothing while every conversation is unread or stays read', () => {
    const reads = createCardReads('me')
    reads([row('a', true)])
    reads([row('a', true), row('b', false)])
    expect(readChatNotifications).not.toHaveBeenCalled()
  })
})

// @@@cold-start-card: what the push service showed while the app was not running, taken over at the first answer of my list.
describe('a cold start lists the conversations new since the last run', () => {
  const call = (seq: number, at = '2026-12-16T10:00:00Z', preview = 'hi') => ({ chat_id: 'x', message_id: `m${seq}`, seq, created_at: at, preview })
  const row = (id: string, over: Partial<ChatItem> = {}) => ({ id, kind: 'group', name: id, is_muted: false,
    first_unread: { message_id: 'u', seq: 1 }, latest_call: call(9), ...over }) as unknown as ChatItem
  const names = { peer: () => null, caller: () => null, newestMine: () => false }
  const title = { title: (r: ChatItem) => r.name, caller: (r: ChatItem) => (r.kind === 'dm' ? 'never' : `${r.id} author`), newestMine: (r: ChatItem) => r.id.startsWith('mine') }

  it('compares with the list stored by the last run: a call after it is new, one before it is not', () => {
    const before = new Map([['old', 9], ['new', 5]])
    expect(listedSince(before, [row('old'), row('new'), row('unseen')], title).map(c => c.id)).toEqual(['new', 'unseen'])
  })

  it('never lists a conversation for my own message: only a call on me is new, and a read one or a muted one is not', () => {
    const before = new Map([['replied', 3], ['read', 3], ['muted', 3]])
    const rows = [
      // I answered on another device: my message reads everything before it, and calls none.
      row('replied', { first_unread: null, latest_call: null }),
      row('read', { first_unread: null }),
      row('muted', { is_muted: true }),
    ]
    expect(listedSince(before, rows, title)).toEqual([])
  })

  // A direct conversation's row has no latest call (every message of theirs calls on me): its newest message is the line.
  const dm = (id: string, latest: number, over: Partial<ChatItem> = {}) => row(id, { kind: 'dm', latest_call: null, next_message_seq: latest + 1,
    last_message_preview: `dm ${latest}`, last_message_at: '2026-12-16T10:01:00Z', ...over })

  it('lists a direct conversation with a message after the stored list while it is unread, and not one I answered', () => {
    const before = new Map([['new', 3], ['old', 3], ['answered', 3]])
    const rows = [dm('new', 4), dm('old', 3), dm('answered', 5, { first_unread: null })]
    expect(listedSince(before, rows, title).map(c => [c.id, c.body])).toEqual([['new', 'dm 4']])
  })

  // Review counterexample: the peer's message (5) was unread when the last run stored the list; then mine (6) went in
  // without reading the conversation (a forward, an agent sending as me). The server keeps it unread under my message.
  it('does not list a direct conversation whose newest message is mine, even while it stays unread', () => {
    const rows = [dm('mine-forward', 6, { first_unread: { message_id: 'u5', seq: 5 }, last_message_preview: 'my forward' } as Partial<ChatItem>)]
    expect(listedSince(new Map([['mine-forward', 5]]), rows, title)).toEqual([])
  })

  it('lists oldest first, with the call as the line and the kind the card draws', () => {
    const rows = [row('b', { latest_call: call(4, '2026-12-16T10:05:00Z', 'later') }), dm('a', 4, { last_message_preview: 'first' })]
    expect(listedSince(new Map(), rows, title)).toEqual([
      { id: 'a', kind: 'dm', name: 'a', body: 'first', sentAt: Date.parse('2026-12-16T10:01:00Z'), author: '' },
      { id: 'b', kind: 'group', name: 'b', body: 'later', sentAt: Date.parse('2026-12-16T10:05:00Z'), author: 'b author' },
    ])
  })

  it('compares once per run: the stored list is read before this run writes over it', () => {
    const listing = createCardListing('me', new Map([['a', 1]]))
    listing([row('a')], names)
    listing([row('a', { latest_call: call(12) })], names)
    expect(listChatNotifications).toHaveBeenCalledOnce()
    expect(listChatNotifications.mock.calls[0]![0]).toBe('me')
    expect((listChatNotifications.mock.calls[0]![1] as Array<{ id: string }>).map(c => c.id)).toEqual(['a'])
  })

  it('is per account: each compares with its own stored list, once', () => {
    createCardListing('me', new Map([['a', 9]]))([row('a')], names)
    createCardListing('other', new Map([['a', 1]]))([row('a')], names)
    expect(listChatNotifications.mock.calls.map(([account, found]) => [account, (found as Array<{ id: string }>).map(c => c.id)])).toEqual([['me', []], ['other', ['a']]])
  })

  it('lists nothing, and leaves the push card alone, when the last run stored no list', () => {
    createCardListing('me', null)([row('a')], names)
    expect(listChatNotifications).not.toHaveBeenCalled()
  })
})
