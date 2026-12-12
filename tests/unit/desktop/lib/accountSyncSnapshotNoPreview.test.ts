// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ chatDb: {}, dataClient: {}, identityDb: {} }))
const { decodeAccountSnapshot } = await import('../../../../apps/desktop/src/lib/account/accountSyncSnapshot')
const { assemble } = await import('../../../../apps/desktop/src/lib/messages/chatProjectionAlgebra')

const at = '2026-12-01T21:50:01.255+00:00'
const member = (userId: string, extra: Record<string, unknown>) => ({
  chat_id: 'dm1', user_id: userId, role: 'member', version: 1, is_pinned: false, joined_at: at, updated_at: at, last_read_seq: 0,
  historical_only: false, is_marked_unread: false, inbox_published_at: at, notification_level: 'all',
  conversation_cleared_at: null, conversation_deleted_at: null, native_personal_activity_at: null, personal_state_observed_revision: null,
  native_personal_activity_revision: null, ...extra,
})
const identity = (id: string, extra: Record<string, unknown>) => ({
  id, bio: null, type: 'human', avatar: null, category: null, device_id: null, created_at: at, local_path: null, removed_at: null,
  updated_at: at, gugu_number: null, is_official: false, agent_public: false, display_name: id, owner_user_id: null,
  desired_status: 'online', session_archived_at: null, session_lifecycle_revision: 1, ...extra,
})
// My agent's direct conversation used only through its local session: no message on the server (its preview row has no
// time), my native activity in it is newer than nothing. sync_snapshot lists a preview row for every conversation.
const snapshot = {
  account_id: 'me', revision: '5',
  chats: [{ id: 'dm1', kind: 'dm', name: 'Codex 2', status: 'active', public_id: 1, avatar_url: null, created_at: at, source_chat_id: null,
    next_message_seq: 1, pinned_message_id: null, source_message_id: null }],
  memberships: [
    member('me', { role: 'owner', native_personal_activity_at: at, native_personal_activity_revision: '3' }),
    member('agent', { role: 'member' }),
  ],
  identities: [
    identity('me', { type: 'human', display_name: 'me', gugu_number: 1 }),
    identity('agent', { type: 'agent', display_name: 'Codex 2', device_id: 'device', owner_user_id: 'me' }),
  ],
  previews: [{ chat_id: 'dm1', created_at: null, preview: null, preview_source: null, send_group_size: null }],
  attention: [{ chat_id: 'dm1', first_unread: null, calls: 0, first_call: null, latest_seq: 0, head_seq: null }],
  overrides: [],
  presence: {},
}

describe('a conversation with no visible message in the account snapshot', () => {
  it('has no preview, and the list still assembles with its native activity as its time', () => {
    const { cells } = decodeAccountSnapshot(snapshot, 'me')
    const rows = assemble(cells, 'me')
    expect(rows.map(row => row.id)).toEqual(['dm1'])
    expect(rows[0]).toMatchObject({ last_message_at: at })
  })
})

it.each([
  ['human sticker', 'me', { is_sticker: true }, true],
  ['agent sticker', 'agent', { is_sticker: true }, true],
  ['ordinary file with the same name', 'agent', { is_sticker: false }, undefined],
  ['recalled sticker', 'agent', { is_sticker: false, retracted_at: at }, undefined],
  ['old backend response', 'agent', {}, undefined],
] as const)('keeps the server sticker marker on a cold start: %s', (_label, sender, marker, expected) => {
  const input = { ...snapshot, previews: [{ chat_id: 'dm1', created_at: at, content_type: 'attachment',
    sender_user_id: sender, preview: 'sticker.webp', ...marker }] }
  const { cells } = decodeAccountSnapshot(input, 'me')
  const [chat] = assemble(cells, 'me')
  expect(chat?.last_message_preview).toBe('sticker.webp')
  expect(chat?.last_message_is_sticker).toBe(expected)
})
