import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatMcpTimestamp } from '../../../../apps/desktop/preinstalled-apps/workspace/tool-timestamp.mjs'
import { setOwnerTimeZoneContext } from '../../../../apps/desktop/src/session/shared/core/automations/timezone'
// @ts-expect-error -- the real IM tool dispatcher is an untyped ESM module.
import { callTool } from '../../../../apps/desktop/electron/mcp/gugu-im-server.mjs'

const OWNER = '00000000-0000-4000-8000-000000000001'
const AGENT = '00000000-0000-4000-8000-000000000002'
const GROUP = '00000000-0000-4000-8000-000000000003'
const OTHER = '00000000-0000-4000-8000-000000000004'
const TOPIC = '00000000-0000-4000-8000-000000000005'
const BEFORE = '2026-12-06T15:59:59.999999Z'
const AFTER = '2026-12-06T16:00:00+00:00'
const MIDNIGHT = '2026-12-07T00:00:00+08:00'
const context = {
  agentId: AGENT, supabaseUrl: 'https://testing.invalid', anonKey: '',
  getAccessToken: async () => 'test.' + Buffer.from(JSON.stringify({ sub: OWNER })).toString('base64url') + '.test',
}
const read = async (name: string, args: Record<string, unknown>, deps: object, current = context) =>
  JSON.parse(String(await callTool(current, name, args, deps)))

const ownerZone = (time_zone: string) => setOwnerTimeZoneContext({
  time_zone, status: 'device', source_device_id: 'fixture', source_last_seen_at: null, read_at: AFTER,
})
beforeEach(() => ownerZone('Asia/Shanghai'))
afterEach(() => setOwnerTimeZoneContext(null))

describe('agent timestamps at the tool boundary', () => {
  it('uses the owner zone live instead of a fixed offset or the host zone', async () => {
    const before = '2026-03-08T06:59:59.999999Z'
    const after = '2026-03-08T07:00:00.123456Z'
    const previousDay = '2026-03-08T18:14:59.999999Z'
    const newDay = '2026-03-08T18:15:00.123456Z'
    const restRpc = vi.fn(async () => [
      { id: OTHER, name: 'Expert before DST', updated_at: before },
      { id: GROUP, name: 'Expert after DST', updated_at: after },
    ])
    ownerZone('America/New_York')
    expect((await read('expert_list', {}, { restRpc })).items).toMatchObject([
      { updated_at: '2026-03-08T01:59:59.999999-05:00' },
      { updated_at: '2026-03-08T03:00:00.123456-04:00' },
    ])
    restRpc.mockResolvedValue([
      { id: OTHER, name: 'Expert before midnight', updated_at: previousDay },
      { id: GROUP, name: 'Expert after midnight', updated_at: newDay },
    ])
    ownerZone('Asia/Kathmandu')
    expect((await read('expert_list', {}, { restRpc })).items).toMatchObject([
      { updated_at: '2026-03-08T23:59:59.999999+05:45' },
      { updated_at: '2026-03-09T00:00:00.123456+05:45' },
    ])
  })

  it('normalizes already-authorized chat recency without directly reading chat or roster timestamps', async () => {
    const restRpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
      if (name === 'list_member_ids') return [{ user_id: OWNER, role: 'owner' }]
      if (name === 'list_owner_groups_as') return [{ chat_id: GROUP, name: 'Group', joined: true }]
      if (name === 'list_topics_of_chat') return [{ chat_id: TOPIC, name: 'Topic', last_message_at: AFTER }]
      if (name === 'list_my_chats_as' && args.p_as_user_id === AGENT) return [
        { chat_id: GROUP, name: 'First', kind: 'group', last_message_at: BEFORE },
        { chat_id: OTHER, name: 'Never posted', kind: 'group', last_message_at: null },
        { chat_id: TOPIC, name: 'Topic', kind: 'topic', last_message_at: AFTER },
      ]
      return []
    })
    const restGet = vi.fn(async (path: string) => {
      if (path.startsWith('users?')) return [{ id: OWNER, display_name: 'A', type: 'human' }]
      if (path.includes('is_pinned=is.true') || path.startsWith('active_friendships?')) return []
      throw new Error('chat and roster timestamps require the actor RPC')
    })
    const deps = { restRpc, restGet }
    const member = (await read('message_members', { chat_id: GROUP }, deps)).items[0]
    expect(member).toEqual({ user_id: `user:${OWNER}`, role: 'owner', display_name: 'A', type: 'human', gugu_number: null, is_self: false })
    const group = (await read('group_list', {}, deps)).items[0]
    expect(group).toMatchObject({ chat_id: GROUP, name: 'Group', joined: true })
    expect(group).not.toHaveProperty('created_at')
    expect(group).not.toHaveProperty('last_message_at')
    const topic = (await read('topic_list', { chat_id: GROUP }, deps)).items[0]
    expect(topic).toEqual({ chat_id: TOPIC, name: 'Topic', last_message_at: AFTER, link: `gugu-chat://${TOPIC}` })
    const chats = (await read('message_conversations', { kind: 'group' }, deps)).items
    expect(chats).toMatchObject([
      { id: GROUP, last_message_at: '2026-12-06T23:59:59.999999+08:00' },
      { id: OTHER, last_message_at: null },
    ])
    expect(chats[0]).not.toHaveProperty('created_at')
    const topicConversation = (await read('message_conversations', { kind: 'topic' }, deps)).items[0]
    expect(topicConversation).toMatchObject({ id: TOPIC, last_message_at: AFTER })
  })

  it('keeps the existing rejection from the actor RPC', async () => {
    const restRpc = vi.fn(async () => { throw new Error('actor forbidden') })
    const restGet = vi.fn(async () => [])
    await expect(read('topic_list', { chat_id: GROUP }, { restRpc, restGet })).rejects.toThrow('actor forbidden')
    expect(restGet).not.toHaveBeenCalled()
  })

  it('shows expert modification time from experts_as without inferring it from expert creation', async () => {
    const restRpc = vi.fn(async () => [{ id: OTHER, owner_user_id: OWNER, name: 'Expert', updated_at: BEFORE, created_at: AFTER }])
    const out = await read('expert_list', {}, { restRpc })
    expect(out.items).toEqual([{ id: OTHER, name: 'Expert', mine: true, updated_at: '2026-12-06T23:59:59.999999+08:00' }])
    expect(restRpc).toHaveBeenCalledTimes(1)
    expect(await read('expert_get', { expert_id: OTHER }, { restRpc, restGet: async () => [] })).toMatchObject({
      id: OTHER, name: 'Expert', updated_at: '2026-12-06T23:59:59.999999+08:00',
    })
  })

  it('formats the existing friendship lookup in the owner zone without adding reads or leaking agent rows', async () => {
    const friends = [
      { user_a_id: OWNER, user_b_id: OTHER, created_at: '2026-03-08T06:59:59.999999Z' },
      { user_a_id: GROUP, user_b_id: OWNER, created_at: '2026-03-08T07:00:00.123456Z' },
      { user_a_id: OWNER, user_b_id: AGENT, created_at: '2026-03-08T07:00:00.123456Z' },
    ]
    const restGet = vi.fn(async (path: string) => {
      if (path.startsWith('active_friendships?')) return friends
      if (path.startsWith('users?')) return [
        { id: OTHER, display_name: 'A', type: 'human' },
        { id: GROUP, display_name: 'B', type: 'human' },
        { id: AGENT, display_name: 'C', type: 'agent' },
      ]
      return []
    })
    const lookup = `active_friendships?or=(user_a_id.eq.${OWNER},user_b_id.eq.${OWNER})&select=user_a_id,user_b_id,created_at`
    const restRpc = vi.fn(async () => [])
    ownerZone('America/New_York')
    expect((await read('owner_friends_list', {}, { restGet, restRpc })).items).toMatchObject([
      { user_id: `user:${OTHER}`, friends_since: '2026-03-08T01:59:59.999999-05:00' },
      { user_id: `user:${GROUP}`, friends_since: '2026-03-08T03:00:00.123456-04:00' },
    ])
    friends[0]!.created_at = '2026-03-08T18:14:59.999999Z'
    friends[1]!.created_at = '2026-03-08T18:15:00.123456Z'
    ownerZone('Asia/Kathmandu')
    expect((await read('owner_friends_list', {}, { restGet, restRpc })).items).toMatchObject([
      { user_id: `user:${OTHER}`, friends_since: '2026-03-08T23:59:59.999999+05:45' },
      { user_id: `user:${GROUP}`, friends_since: '2026-03-09T00:00:00.123456+05:45' },
    ])
    expect(restGet.mock.calls.filter(([path]) => path.startsWith('active_friendships?'))).toEqual([
      [lookup, 'identity'], [lookup, 'identity'],
    ])
    expect(restGet).toHaveBeenCalledTimes(8)
    expect(restRpc).not.toHaveBeenCalled()
  })

  it('preserves an older session peer shape and shifts only authoritative timestamp fields', async () => {
    const runHostAction = vi.fn(async () => [
      { sessionId: 'new', identity: { users: { id: AGENT } }, title: 'New', created_at: BEFORE, last_active_at: AFTER, duration_ms: 3 },
      { sessionId: 'sqlite', title: 'SQLite', created_at: '2026-12-06 16:00:00', last_active_at: null },
      { sessionId: 'old', title: 'Legacy', last_active_at: null },
    ])
    const out = await read('session_peers', {}, {}, { ...context, runHostAction } as typeof context)
    expect(out.items).toEqual([
      { session: 'session:new', aid: `aid:${AGENT}`, title: 'New', is_self: true, created_at: '2026-12-06T23:59:59.999999+08:00', last_active_at: MIDNIGHT, duration_ms: 3 },
      { session: 'session:sqlite', title: 'SQLite', is_self: false, created_at: MIDNIGHT, last_active_at: null },
      { session: 'session:old', title: 'Legacy', is_self: false, last_active_at: null },
    ])
  })
})

describe('timestamp presentation only', () => {
  it.each([null, undefined, 0, 'unknown', '2026-12-06', '2026-12-06T16:00:00', '2026-02-30T00:00:00Z'])(
    'preserves non-instants: %s', (value) => expect(formatMcpTimestamp(value, 'Asia/Shanghai')).toBe(value),
  )

  it.each([MIDNIGHT, AFTER, '2026-12-06T11:00:00-05:00'])(
    'puts the same instant at midnight for a Shanghai owner: %s', (value) => expect(formatMcpTimestamp(value, 'Asia/Shanghai')).toBe(MIDNIGHT),
  )

  it.each([
    ['America/New_York', '2026-03-08T06:59:59.999999Z', '2026-03-08T01:59:59.999999-05:00'],
    ['America/New_York', '2026-03-08T07:00:00.123456Z', '2026-03-08T03:00:00.123456-04:00'],
    ['America/New_York', '2026-11-01T05:59:59.999999Z', '2026-11-01T01:59:59.999999-04:00'],
    ['America/New_York', '2026-11-01T06:00:00Z', '2026-11-01T01:00:00-05:00'],
    ['Asia/Kathmandu', '2026-03-08T07:00:00.123456Z', '2026-03-08T12:45:00.123456+05:45'],
    ['UTC', '2026-03-08T07:00:00.123456Z', '2026-03-08T07:00:00.123456+00:00'],
  ])('uses the offset in %s at %s', (timeZone, value, expected) => {
    expect(formatMcpTimestamp(value, timeZone)).toBe(expected)
    expect(Date.parse(expected)).toBe(Date.parse(value))
  })
})
