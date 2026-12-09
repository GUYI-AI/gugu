import { expect, it } from 'vitest'
import {
  assemble, EMPTY_PLANNER, entityKey, membershipId, observe, planWave,
  type ChatValue, type EntityValue, type LineValue, type MembershipValue, type ProjectionCache, type ProjectionOperation,
} from '@/lib/messages/chatProjectionAlgebra'

const chatId = 'conversation'
const viewer = 'reader'
const messageAt = '2026-11-01T12:00:00.000Z'
const nativeAt = '2026-11-01T12:00:01.000Z'
const chat: ChatValue = {
  id: chatId, public_id: null, kind: 'group', status: 'active', name: 'Room', avatar_url: null,
  created_at: '2026-11-01T10:00:00.000Z',
  next_message_seq: 8, pinned_message_id: null, source_chat_id: null, source_message_id: null, peer_user_id: null,
}
const member: MembershipValue = {
  chat_id: chatId, user_id: viewer, last_read_seq: 4, version: 3, settings_version: 0, notification_level: 'all',
  is_pinned: false, updated_at: messageAt, joined_at: chat.created_at, inbox_published: true, role: 'owner', list_v: '0',
}
const line: LineValue = {
  chat_id: chatId, preview: { chat_id: chatId, created_at: messageAt, preview: 'visible preview', notice: null, send_group_size: 2 },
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
  expect(rows[0]).toMatchObject({ last_message_at: null, last_message_preview: null, last_message_notice: null, last_message_send_group_size: null })
})

it.each([
  { nativeActivity: messageAt, expectedAt: messageAt, preview: 'visible preview', count: 2 },
  { nativeActivity: nativeAt, expectedAt: nativeAt, preview: null, count: null },
])('selects the activity at $expectedAt without using a mismatched message preview', ({ nativeActivity, expectedAt, preview, count }) => {
  const rows = assemble(projection({ native_personal_activity_at: nativeActivity }), viewer)
  expect(rows[0]).toMatchObject({ last_message_at: expectedAt, last_message_preview: preview, last_message_send_group_size: count })
})

function event(name: string, changes: Partial<ProjectionOperation> = {}): ProjectionOperation {
  return { event: name, revision: '9', chatId, entityId: viewer, ...changes }
}
const keysFor = (operation: ProjectionOperation) => [...observe(EMPTY_PLANNER, new Map(), [operation]).dirty.keys()]

it.each([
  { name: 'chat_meta_changed', change: {}, expected: [entityKey('override', 'group/' + chatId)] },
  { name: 'group_collab_changed', change: {}, expected: [] },
  { name: 'presence_changed', change: {}, expected: [] },
])('keeps $name scoped to its named keys ($change)', ({ name, change, expected }) => {
  expect(keysFor(event(name, change))).toEqual(expected)
})

it.each([
  // Who sits in a room is its roster cell, moved by the channels (@@@roster-changes): the projection claims no member log.
  { name: 'chat_members_changed', change: {}, error: 'unknown account revision event: chat_members_changed' },
  { name: 'constructor', change: {}, error: 'unknown account revision event: constructor' },
])('retains the exact rejection for $name', ({ name, change, error }) => {
  expect(() => keysFor(event(name, change))).toThrow(error)
})

// @@@line-carries — a conversation, my seat in it and its aliases have no read of their own: one my_list read of the
// conversations they belong to settles them all.
it('reads a conversation, my seat and its aliases as the lines they belong to, each conversation once', () => {
  const dirty = new Map([
    entityKey('chat', 'g-1'), entityKey('membership', membershipId('g-1', viewer)), entityKey('override', 'group/g-1'),
    entityKey('override', 'peer'), entityKey('line', 'd-1'), entityKey('override', 'stranger'),
    entityKey('identity', 'peer'),
  ].map(key => [key, '1'] as const))
  const planned = planWave({ dirty, inflight: new Map() }, '1', userId => userId === 'peer' ? ['d-1'] : [])
  expect(Object.fromEntries(planned.groups)).toEqual({ line: [['d-1', 'g-1']], identity: [['peer']] })
  // Every key named is in flight as named; my alias for someone I have no conversation with reads nothing here.
  expect([...planned.claimed].sort()).toEqual([...dirty.keys()].sort())
  expect([...planned.next.inflight.keys()].sort()).toEqual([...dirty.keys()].sort())
})
