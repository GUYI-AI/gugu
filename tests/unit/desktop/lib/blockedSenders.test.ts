// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readHeadEvent } from '../../../../apps/desktop/src/lib/sync/listEvents'
import { setBlockedSenders } from '../../../../apps/desktop/src/lib/safety/blockedSenders'
import { createServer, ME } from './sync/server'

vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ chatDb: {}, dataClient: {}, identityDb: {} }))
const { readConversationEvent } = await import('../../../../apps/desktop/src/lib/conversationChannel')

/**
 * @@@blocked-senders - a room's channels say the same thing to every member, so the client is who leaves a blocked
 * sender out of what they carry. Everything read from the server already does.
 */
const server = createServer()
server.add('g', 'group')
const head = server.message('g', 'ann', false)[0]!.payload as Record<string, unknown>

afterEach(() => setBlockedSenders([]))

describe('a room channel while somebody is blocked', () => {
  it('their head event moves the group on and says nothing', () => {
    expect(readHeadEvent('g', 'head', head, ME).changes.map(change => change.kind)).toEqual(['head', 'message'])
    setBlockedSenders(['ann'])
    expect(readHeadEvent('g', 'head', head, ME).changes.map(change => change.kind)).toEqual(['head'])
    setBlockedSenders(['bob'])
    expect(readHeadEvent('g', 'head', head, ME).changes.map(change => change.kind)).toEqual(['head', 'message'])
  })
  it('a row line, one for the whole group, is read again instead of taken', () => {
    setBlockedSenders(['bob'])
    expect(readHeadEvent('g', 'row', { chat_id: 'g', head_seq: 4, line: { id: 'g' } }, ME).changes.map(change => change.kind)).toEqual(['head', 'doubt'])
  })
  it('their message on a conversation channel counts as one that is not mine to see', () => {
    const sender = 'aaaaaaaa-0000-4000-8000-000000000001'
    const row = {
      ev: 5, id: 'm-5', seq: 5, chat_id: 'chat-1', content: 'hello', via_app: null, edited_at: null, reactions: [],
      created_at: '2026-11-29T10:27:54.280742+00:00', deleted_at: null, deliveries: [], is_whisper: false, annotations: null,
      to_user_ids: ['*'], via_webhook: null, agent_sender: null, content_type: 'text', file_blob_id: null, file_item_id: null,
      retracted_at: null, file_metadata: null, send_group_id: null, sent_by_agent: false, is_thread_root: false,
      sender_user_id: sender, thread_root_id: null, delivery_blocks: [], send_group_size: null, reply_to_content: null,
      via_webhook_name: null, client_message_id: null, reply_to_message_id: null, reply_to_sender_user_id: null, forwarded_from_message_id: null,
    }
    const read = () => readConversationEvent('chat-1', 'message', { ev: 5, id: 'rt-5', row }, 'me')
    expect(read().kind).toBe('message')
    setBlockedSenders([sender])
    expect(read()).toEqual({ kind: 'hidden', ev: 5, seq: 5 })
  })
})
