// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ chatDb: {}, dataClient: {}, identityDb: {} }))
const { messageFromChannelRow } = await import('../../../../apps/desktop/src/lib/channelMessageRow')

const A = 'aaaaaaaa-0000-4000-8000-000000000001'
const B = 'bbbbbbbb-0000-4000-8000-000000000002'
// A row as the backend's channel sample carries it (chat:<id> message, 11-29).
const row = (extra: Record<string, unknown> = {}) => ({
  ev: 1, id: 'm-1', seq: 1, chat_id: 'chat-1', content: 'hello @Sample B', via_app: null, edited_at: null, reactions: [],
  created_at: '2026-11-29T06:01:38.506373+00:00', deleted_at: null, deliveries: [], is_whisper: false, annotations: null,
  to_user_ids: [B], via_webhook: null, agent_sender: null, content_type: 'text', file_blob_id: null, file_item_id: null, retracted_at: null, file_metadata: null, send_group_id: null, sent_by_agent: false, is_thread_root: false,
  sender_user_id: A, thread_root_id: null, delivery_blocks: [], send_group_size: null, reply_to_content: null, via_webhook_name: null,
  client_message_id: null, reply_to_message_id: null, reply_to_sender_user_id: null, forwarded_from_message_id: null, ...extra,
})

describe('a message as its conversation\'s channel carries it', () => {
  it('becomes the reader\'s message: overlays folded for whoever reads it', () => {
    const shared = row({ ev: 4, reactions: [{ user_id: A, emoji: '👍' }, { user_id: B, emoji: '👍' }],
      deliveries: [{ status: 'read', device_id: `gugu-agent:${B}` }], delivery_blocks: [{ agent_user_id: 'agent-x', reason: 'archived' }] })
    const forB = messageFromChannelRow(shared, B)
    expect(forB).toMatchObject({ id: 'm-1', chat_id: 'chat-1', seq: 1, ev: 4 })
    expect(forB.message).toMatchObject({ id: 'm-1', content: 'hello @Sample B', is_mine: false, delivered: true, delivery_status: 'read',
      reactions: [{ emoji: '👍', count: 2, my_reaction: true }], delivery_blocks: [{ agent_user_id: 'agent-x', reason: 'archived' }] })
    expect(messageFromChannelRow(shared, A).message).toMatchObject({ is_mine: true, delivery_status: null })
  })

  it('a deleted message leaves the conversation', () => {
    expect(messageFromChannelRow(row({ ev: 7, deleted_at: '2026-11-29T07:00:00Z', content: '' }), B)).toEqual({ id: 'm-1', chat_id: 'chat-1', seq: 1, ev: 7, message: null })
  })

  it('a row with a field the client cannot read keeps its place and records why', () => {
    const bad = row({ id: 'm-bad', content_type: 'attachment', file_metadata: { status: 'ready', source: 'managed-object', sha256: null } })
    for (let read = 0; read < 2; read++) {
      const { id, message } = messageFromChannelRow(bad, B)
      expect(id).toBe('m-bad')
      expect(message).toMatchObject({ id: 'm-bad', chat_id: 'chat-1', seq: 1, file_metadata: null })
      expect(message?.unreadable).toEqual(expect.any(String))
      expect(message?.unreadable).not.toBe('')
    }
    expect(messageFromChannelRow(row({ id: 'm-no-sender', sender_user_id: '' }), B).message).toMatchObject({ id: 'm-no-sender', sender_user_id: null, unreadable: 'sender_user_id is missing' })
    expect(messageFromChannelRow(row(), B).message?.unreadable).toBeUndefined()
  })

  it('a comment the database takes and this client does not: the message keeps its place, and the rest of it is read', () => {
    const comment = { number: 1, target: 'a.md', comment: 'c', promptText: 'p' }
    expect(messageFromChannelRow(row({ annotations: [comment] }), B).message).toMatchObject({ annotations: [comment] })
    for (const bad of [{ ...comment, target: '' }, { ...comment, promptText: '' }, { ...comment, number: 1.5 }]) {
      expect(messageFromChannelRow(row({ annotations: [comment, bad] }), B).message).toMatchObject({ id: 'm-1', seq: 1, content: 'hello @Sample B', annotations: null, unreadable: expect.stringContaining('annotations') })
    }
  })

  it('a row outside the contract fails loudly', () => {
    expect(() => messageFromChannelRow(row({ ev: undefined }), B)).toThrow('numeric seq and ev')
    expect(() => messageFromChannelRow(row({ reactions: undefined }), B)).toThrow('no reactions')
  })
})
