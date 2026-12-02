// @vitest-environment node
// A chat banner is decided by the server's call rows: an @ of me, @all, a reply to me, any message of a direct
// conversation's other side — not by reading the message again on this device.
import { describe, expect, it } from 'vitest'
import { createChatNotificationPayload, shouldNotify, type MessageArrival } from '@gugu/core/shared/ui/notificationModels'
import type { ChatItem } from '@gugu/core/shared/types/chat'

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

describe('shared notification attention decisions', () => {
  const context = { enabled: true, onScreen: false }

  it('rings for a new agent request, including a changed waiting reason', () => {
    const approval = { status: 'needs_user', detail: 'approval' } as const
    const question = { status: 'needs_user', detail: 'question' } as const
    const done = { status: 'idle', detail: 'done' } as const

    expect(shouldNotify({ kind: 'agent', previous: null, next: approval }, context)).toBe(true)
    expect(shouldNotify({ kind: 'agent', previous: approval, next: { ...approval } }, context)).toBe(false)
    expect(shouldNotify({ kind: 'agent', previous: approval, next: question }, context)).toBe(true)
    expect(shouldNotify({ kind: 'agent', previous: approval, next: done }, context)).toBe(false)
    expect(shouldNotify({ kind: 'agent', previous: question, next: null }, context)).toBe(false)
    expect(shouldNotify({ kind: 'agent', previous: null, next: approval }, { ...context, enabled: false })).toBe(false)
  })

  it('uses only positive increases in visible, unmuted chat calls', () => {
    const previous = chat({ calls: 1 })
    const next = chat({ calls: 2, kind: 'topic' })

    expect(shouldNotify({ kind: 'chat', previous: undefined, next }, context)).toBe(true)
    expect(shouldNotify({ kind: 'chat', previous, next }, context)).toBe(true)
    expect(shouldNotify({ kind: 'chat', previous: next, next }, context)).toBe(false)
    expect(shouldNotify({ kind: 'chat', previous: next, next: previous }, context)).toBe(false)
    expect(shouldNotify({ kind: 'chat', previous, next: { ...next, calls: 0 } }, context)).toBe(false)
    expect(shouldNotify({ kind: 'chat', previous, next: { ...next, is_muted: true } }, context)).toBe(false)
    expect(shouldNotify({
      kind: 'chat', previous, next: { ...next, source_conversation_hidden_at: '2026-01-01T00:00:00Z' },
    }, context)).toBe(false)
    expect(shouldNotify({ kind: 'chat', previous, next }, { ...context, onScreen: true })).toBe(false)
  })

  it('ignores an arrival keyed to a different conversation or without its own sequence', () => {
    expect(decide(chat(), arrival({ chat_id: 'different' }))).toBe(false)
    expect(decide(chat(), arrival({ thread: true, seq: 0 }))).toBe(false)
  })
})
