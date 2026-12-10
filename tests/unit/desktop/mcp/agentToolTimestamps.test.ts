import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatMcpTimestamp } from '../../../../apps/desktop/preinstalled-apps/workspace/tool-timestamp.mjs'
import { setOwnerTimeZoneContext } from '../../../../apps/desktop/src/session/shared/core/automations/timezone'
// @ts-expect-error -- the real IM tool dispatcher is an untyped ESM module.
import { callTool } from '../../../../apps/desktop/electron/mcp/gugu-im-server.mjs'

const OWNER = '00000000-0000-4000-8000-000000000001'
const AGENT = '00000000-0000-4000-8000-000000000002'
const GROUP = '00000000-0000-4000-8000-000000000003'
const OTHER = '00000000-0000-4000-8000-000000000004'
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
    const restRpc = vi.fn(async () => [{ id: OTHER, name: 'Expert', updated_at: '2026-03-08T07:00:00.123456Z' }])
    ownerZone('America/New_York')
    expect(await read('expert_get', { expert_id: OTHER }, { restRpc }))
      .toMatchObject({ updated_at: '2026-03-08T03:00:00.123456-04:00' })
    ownerZone('Asia/Kathmandu')
    expect(await read('expert_get', { expert_id: OTHER }, { restRpc }))
      .toMatchObject({ updated_at: '2026-03-08T12:45:00.123456+05:45' })
  })

  it('shows the actual active seat join time without fetching a second roster or inferring an unreadable timestamp', async () => {
    const restRpc = vi.fn(async () => [{ user_id: OWNER, role: 'owner' }, { user_id: OTHER, role: 'member' }])
    const restGet = vi.fn(async (path: string) => path.startsWith('users?')
      ? [{ id: OWNER, display_name: 'A', type: 'human' }, { id: OTHER, display_name: 'B', type: 'human' }]
      : [{ user_id: OWNER, joined_at: AFTER }, { user_id: AGENT, joined_at: BEFORE }])
    const out = await read('message_members', { chat_id: GROUP }, { restRpc, restGet })
    expect(restRpc).toHaveBeenCalledWith('list_member_ids', { p_chat_id: GROUP, p_as_user_id: AGENT })
    expect(restGet.mock.calls[1]?.[0]).toBe(`active_members?chat_id=eq.${GROUP}&user_id=in.(${OWNER},${OTHER})&select=user_id,joined_at`)
    expect(out.items).toEqual([
      { user_id: `user:${OWNER}`, role: 'owner', display_name: 'A', type: 'human', gugu_number: null, is_self: false, joined_at: MIDNIGHT },
      { user_id: `user:${OTHER}`, role: 'member', display_name: 'B', type: 'human', gugu_number: null, is_self: false, joined_at: null },
    ])
  })

  it('keeps chat order and null recency, and shows distinct group creation and last-message instants', async () => {
    const restRpc = vi.fn(async (_name: string, args: Record<string, string>) => args.p_as_user_id === AGENT ? [
      { chat_id: GROUP, name: 'First', kind: 'group', last_message_at: AFTER },
      { chat_id: OTHER, name: 'Never posted', kind: 'group', last_message_at: null },
    ] : [])
    const restGet = vi.fn(async (path: string) => path.startsWith('chats?')
      ? [{ id: GROUP, created_at: BEFORE }, { id: OTHER, created_at: AFTER }] : [])
    const out = await read('message_conversations', { kind: 'group' }, { restRpc, restGet })
    expect(out.items).toMatchObject([
      { id: GROUP, created_at: '2026-12-06T23:59:59.999999+08:00', last_message_at: MIDNIGHT },
      { id: OTHER, created_at: MIDNIGHT, last_message_at: null },
    ])
  })

  it('does not look up last message activity in groups the agent has not joined', async () => {
    const restRpc = vi.fn(async () => [
      { chat_id: GROUP, name: 'Joined', joined: true },
      { chat_id: OTHER, name: 'Not joined', joined: false },
    ])
    const restGet = vi.fn(async (path: string) => {
      if (path.endsWith('created_at')) return [{ id: GROUP, created_at: BEFORE }, { id: OTHER, created_at: BEFORE }]
      if (path.endsWith('last_message_at')) return [{ id: GROUP, last_message_at: AFTER }, { id: OTHER, last_message_at: AFTER }]
      return []
    })
    const out = await read('group_list', {}, { restRpc, restGet })
    expect(restGet).toHaveBeenCalledWith(`chats?id=in.(${GROUP})&select=id,last_message_at`)
    expect(out.items).toMatchObject([
      { chat_id: GROUP, created_at: '2026-12-06T23:59:59.999999+08:00', last_message_at: MIDNIGHT },
      { chat_id: OTHER, created_at: '2026-12-06T23:59:59.999999+08:00', last_message_at: null },
    ])
    restGet.mockClear()
    const filtered = await read('group_list', { name: 'Not joined' }, { restRpc, restGet })
    expect(filtered).toMatchObject({ total: 1, items: [{ chat_id: OTHER, last_message_at: null }] })
    expect(restGet.mock.calls.filter(([path]) => path.startsWith('chats?')))
      .toEqual([[`chats?id=in.(${OTHER})&select=id,created_at`]])
  })

  it('does not query timestamps when the actor cannot read the roster', async () => {
    const restRpc = vi.fn(async () => [])
    const restGet = vi.fn(async () => [])
    expect(await read('message_members', { chat_id: GROUP }, { restRpc, restGet }))
      .toEqual({ total: 0, rows: null, next: null, items: [] })
    expect(restGet).not.toHaveBeenCalled()
  })

  const metadataFailure = (status: number, code: string) => ({
    fetch: vi.fn(async (url: string) => {
      const target = new URL(url)
      const select = target.searchParams.get('select')
      if (select === 'user_id,joined_at' || select === 'id,created_at' || select === 'id,last_message_at')
        return Response.json({ code, message: 'metadata unavailable' }, { status })
      if (target.pathname.endsWith('/users')) return Response.json([{ id: OWNER, display_name: 'A', type: 'human' }])
      return Response.json([])
    }),
    restRpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
      if (name === 'list_my_chats_as' && args.p_as_user_id === OWNER) return []
      if (name === 'list_member_ids') return [{ user_id: OWNER, role: 'owner' }]
      if (name === 'list_topics_of_chat') return [{ chat_id: OTHER, name: 'Topic', last_message_at: AFTER }]
      return [{ chat_id: GROUP, name: 'Group', joined: true, kind: 'group', last_message_at: name === 'list_my_chats_as' ? AFTER : undefined }]
    }),
  })

  it.each([[403, '42501'], [400, '42703'], [404, 'PGRST205']] as const)(
    'reports the actual timestamp read failure on every affected read tool (%s/%s)', async (status, code) => {
      const deps = metadataFailure(status, code)
      await expect(read('message_members', { chat_id: GROUP }, deps)).rejects.toThrow(`HTTP ${status}: metadata unavailable`)
      await expect(read('group_list', {}, deps)).rejects.toThrow(`HTTP ${status}: metadata unavailable`)
      await expect(read('message_conversations', {}, deps)).rejects.toThrow(`HTTP ${status}: metadata unavailable`)
      await expect(read('topic_list', { chat_id: GROUP }, deps)).rejects.toThrow(`HTTP ${status}: metadata unavailable`)
    },
  )

  it.each([[400, '22P02'], [401, 'PGRST301'], [500, '42703']] as const)(
    'does not turn malformed queries, expired authentication or outages into unknown fields (%s/%s)',
    async (status, code) => {
      await expect(read('message_members', { chat_id: GROUP }, metadataFailure(status, code))).rejects.toThrow(`HTTP ${status}`)
    },
  )

  it('never bypasses the primary authority', async () => {
    const restRpc = vi.fn(async () => { throw new Error('actor forbidden') })
    const restGet = vi.fn(async () => [])
    await expect(read('topic_list', { chat_id: GROUP }, { restRpc, restGet })).rejects.toThrow('actor forbidden')
    expect(restGet).not.toHaveBeenCalled()
  })

  it('does not fetch timestamps already present in the authorized group RPC row, including null', async () => {
    const restRpc = vi.fn(async () => [{ chat_id: GROUP, name: 'Group', joined: true, created_at: null, last_message_at: AFTER }])
    const restGet = vi.fn(async () => [])
    const groups = await read('group_list', {}, { restRpc, restGet })
    expect(groups).toMatchObject({ total: 1, items: [{ created_at: null, last_message_at: MIDNIGHT }] })
    expect(restGet.mock.calls).toEqual([[`active_members?user_id=eq.${OWNER}&is_pinned=is.true&select=chat_id`]])
  })

  it('returns only the topic birth timestamp and not unrelated fields from a stored row', async () => {
    const restRpc = vi.fn(async () => [{ chat_id: OTHER, name: 'Topic', last_message_at: null }])
    const restGet = vi.fn(async () => [{ id: OTHER, created_at: AFTER, ignored: 'unrelated' }])
    const out = await read('topic_list', { chat_id: GROUP }, { restRpc, restGet })
    expect(restRpc).toHaveBeenCalledWith('list_topics_of_chat', { p_source_chat_id: GROUP, p_as_user_id: AGENT })
    expect(out.items).toEqual([{ chat_id: OTHER, name: 'Topic', last_message_at: null, link: `gugu-chat://${OTHER}`, created_at: MIDNIGHT }])
  })

  it('shows expert modification time from experts_as without inferring it from expert creation', async () => {
    const restRpc = vi.fn(async () => [{ id: OTHER, name: 'Expert', updated_at: BEFORE, created_at: AFTER }])
    const out = await read('expert_list', {}, { restRpc })
    expect(out.items).toEqual([{ id: OTHER, name: 'Expert', mine: true, updated_at: '2026-12-06T23:59:59.999999+08:00' }])
    expect(restRpc).toHaveBeenCalledTimes(1)
    expect(await read('expert_get', { expert_id: OTHER }, { restRpc })).toMatchObject({
      id: OTHER, name: 'Expert', updated_at: '2026-12-06T23:59:59.999999+08:00',
    })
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
