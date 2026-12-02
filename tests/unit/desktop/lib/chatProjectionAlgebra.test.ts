import { expect, it } from 'vitest'
import {
  assemble, EMPTY_PLANNER, entityKey, membershipId, observe,
  type ChatValue, type EntityValue, type LineValue, type MembershipValue, type ProjectionCache, type ProjectionOperation,
} from '@/lib/messages/chatProjectionAlgebra'

const chatId = 'conversation'
const viewer = 'reader'
const messageAt = '2026-11-01T12:00:00.000Z'
const nativeAt = '2026-11-01T12:00:01.000Z'
const chat: ChatValue = {
  id: chatId, public_id: null, kind: 'group', status: 'active', name: 'Room', avatar_url: null,
  created_at: '2026-11-01T10:00:00.000Z',
  next_message_seq: 8, pinned_message_id: null, source_chat_id: null, source_message_id: null,
}
const member: MembershipValue = {
  chat_id: chatId, user_id: viewer, last_read_seq: 4, version: 3, notification_level: 'all',
  is_pinned: false, updated_at: messageAt, joined_at: chat.created_at, inbox_published: true, role: 'owner',
}
const line: LineValue = {
  chat_id: chatId, preview: { chat_id: chatId, created_at: messageAt, preview: 'visible preview', notice: null },
  latest_seq: 7, first_unread: null, calls: 0, first_call: null, order: 7, seen_seq: 7, origin: 'read',
}
function projection(own: Partial<MembershipValue> = {}, extra: [string, EntityValue][] = []): ProjectionCache {
  const rows: [string, EntityValue][] = [
    [entityKey('line', chatId), line],
    [entityKey('chat', chatId), chat],
    [entityKey('membership', membershipId(chatId, viewer)), { ...member, ...own }],
    ...extra,
  ]
  return new Map(rows.map(([id, value]) => [id, { stamp: '5', value }]))
}

it('leaves activity empty when the viewer line has no preview', () => {
  const rows = assemble(projection({}, [[entityKey('line', chatId), { ...line, preview: null }]]), viewer)
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ last_message_at: null, last_message_preview: null, last_message_notice: null })
})

it.each([
  { nativeActivity: messageAt, expectedAt: messageAt, preview: 'visible preview' },
  { nativeActivity: nativeAt, expectedAt: nativeAt, preview: null },
])('selects the activity at $expectedAt without using a mismatched message preview', ({ nativeActivity, expectedAt, preview }) => {
  const rows = assemble(projection({ native_personal_activity_at: nativeActivity }), viewer)
  expect(rows[0]).toMatchObject({ last_message_at: expectedAt, last_message_preview: preview })
})

it('hides message activity at the clear floor and keeps later native activity', () => {
  const rows = assemble(projection({ conversation_cleared_at: messageAt, native_personal_activity_at: nativeAt }), viewer)
  expect(rows[0]).toMatchObject({ last_message_at: nativeAt, last_message_preview: null, conversation_cleared_at: messageAt })
})

function event(name: string, changes: Partial<ProjectionOperation> = {}): ProjectionOperation {
  return { event: name, revision: '9', chatId, entityId: viewer, ...changes }
}
const keysFor = (operation: ProjectionOperation) => [...observe(EMPTY_PLANNER, new Map(), [operation]).dirty.keys()]

it.each([
  { name: 'chat_members_changed', change: { own: true }, expected: [] },
  { name: 'chat_members_changed', change: { entityId: null }, expected: [entityKey('chat', chatId)] },
  { name: 'chat_members_changed', change: {}, expected: [entityKey('membership', membershipId(chatId, viewer))] },
  { name: 'chat_meta_changed', change: {}, expected: [entityKey('override', 'group/' + chatId)] },
  { name: 'group_collab_changed', change: {}, expected: [] },
])('keeps $name scoped to its named keys ($change)', ({ name, change, expected }) => {
  expect(keysFor(event(name, change))).toEqual(expected)
})

it.each([
  { name: 'chat_members_changed', change: { chatId: null }, error: 'chat_members_changed revision requires chat_id' },
  { name: 'presence_changed', change: { entityId: null }, error: 'presence_changed revision requires entity_id' },
  { name: 'constructor', change: {}, error: 'unknown account revision event: constructor' },
])('retains the exact rejection for $name', ({ name, change, error }) => {
  expect(() => keysFor(event(name, change))).toThrow(error)
})
