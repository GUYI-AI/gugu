// @vitest-environment node
// @@@list-channels — list lines kept current by the chat channels: what each payload means, and what the projection
// does with it (applied in place with no request, or one my_list for that conversation).
import { noteJoining, resetConnectionOwner } from '../../../support/connectionOwner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mergeFetchedChatsPreservingActiveLocal } from '@gugu/core/shared/ui/chatModels'
import { displayIdentity } from '../../../support/testHarness'
import { listRostersAnswer, myListAnswer } from '../../../support/myListAnswer'
import type { LineEvent } from '../../../../apps/desktop/src/lib/listChannels'

type Response = { data: unknown; error: { message: string } | null }
const calls: Array<{ key: string; ids?: readonly string[] }> = []
const rowsByKey = new Map<string, Array<Record<string, unknown>>>()
const failing = new Set<string>() // my_list for any of these ids fails (a backend read error); '*': the whole-list read
const bodiless = new Set<string>() // my_list for any of these ids answers 200 with an empty body (no rows, no error); '*' too
const slow = { wholeMs: 0, inFlight: 0, maxInFlight: 0 } // the whole-list read answers after wholeMs (0: at once)
function builder(key: string, args?: { p_chat_ids?: readonly string[] }): unknown {
  const call: { key: string; ids?: readonly string[] } = { key, ids: args?.p_chat_ids }
  const chain: unknown = new Proxy(function noop() {} as unknown as object, {
    get(_target, prop) {
      if (prop === 'in') return (_column: string, values: readonly string[]) => { call.ids = [...values]; return chain }
      if (prop === 'then') {
        return (onFulfilled: (value: Response) => unknown) => {
          calls.push(call)
          if (key === 'rpc:my_list' && (call.ids ?? ['*']).some(id => failing.has(id))) return Promise.resolve({ data: null, error: { message: 'read failed' } }).then(onFulfilled)
          if (key === 'rpc:my_list' && (call.ids ?? ['*']).some(id => bodiless.has(id))) return Promise.resolve({ data: null, error: null }).then(onFulfilled)
          const rows = rowsByKey.get(key) ?? []
          if (key === 'rpc:list_rosters') return Promise.resolve({ data: listRostersAnswer(rowsByKey.get('active_members') ?? [], call.ids, ME, id => id.startsWith('g-')), error: null }).then(onFulfilled)
          if (key === 'rpc:my_list' && !call.ids && slow.wholeMs > 0) {
            // The answer is what the server had when the read went out.
            const answer = { data: myListAnswer(rowsByKey.get(key) as never, call.ids, rowsByKey.get('active_members') ?? [], ME), error: null }
            slow.inFlight += 1; slow.maxInFlight = Math.max(slow.maxInFlight, slow.inFlight)
            return new Promise(resolve => setTimeout(resolve, slow.wholeMs)).then(() => { slow.inFlight -= 1; return onFulfilled(answer) })
          }
          if (key === 'rpc:my_list') return Promise.resolve({ data: myListAnswer(rows as never, call.ids, rowsByKey.get('active_members') ?? [], ME), error: null }).then(onFulfilled)
          const id = (row: Record<string, unknown>) => String(key === 'rpc:my_list' ? (row.chat as { id: string }).id : key === 'chats' ? row.id : row.chat_id)
          const scoped = call.ids && key !== 'contact_overrides' ? rows.filter(row => call.ids!.includes(id(row))) : rows
          return Promise.resolve({ data: scoped, count: scoped.length, error: null }).then(onFulfilled)
        }
      }
      return () => chain
    },
    apply: () => chain,
  })
  return chain
}
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({
  chatDb: { from: (table: string) => builder(table), rpc: (fn: string, args: { p_chat_ids?: readonly string[] }) => builder(`rpc:${fn}`, args) },
  identityDb: { from: (table: string) => builder(table), rpc: (fn: string, args: { p_chat_ids?: readonly string[] }) => builder(`rpc:${fn}`, args) },
}))
vi.mock('../../../../apps/desktop/src/lib/identityReadAdapter', () => ({
  readDisplayIdentities: async (ids: readonly string[]) => ids.map((id) => displayIdentity(id, { display_name: `name-${id}`, type: 'human' })),
}))
const stored = vi.hoisted(() => ({ writes: [] as Array<Record<string, unknown>> }))
vi.mock('../../../../apps/desktop/src/lib/messageIngest', () => ({
  ingestMessages: async (_account: string, batch: { writes: Array<Record<string, unknown>> }) => { stored.writes.push(...batch.writes); return [] },
  initializeMessages: () => undefined, retireClosedMessageAccount: async () => undefined,
}))
const { createChatProjection, toProjectionOperations } = await import('../../../../apps/desktop/src/lib/chatProjection')
const { attachListChannels, readHeadChannelEvent, readUserChannelEvent } = await import('../../../../apps/desktop/src/lib/listChannels')
const { noteChannel, noteForeground, noteRequest, noteReturn, noteSocket, onBack } = await import('../../../../apps/desktop/src/lib/connection/connectionOwner')
const { subscribeMessageArrivals } = await import('../../../../apps/desktop/src/lib/messageArrivals')
const { onRosterCells, rosterCell, subscribeRosterChanges } = await import('../../../../apps/desktop/src/lib/rosterChanges')
const { announceRoomChange } = await import('../../../../apps/desktop/src/lib/roomChanges')
const { subscribeTopicLineChanges } = await import('../../../../apps/desktop/src/lib/topicLineChanges')
const { readArchivedGroups } = await import('../../../../apps/desktop/src/lib/archivedGroupsRead')

const ME = 'u-me'
const PEER = 'u-peer'
const seat = (chat_id: string, user_id: string, last_read_seq = 1) => ({
  chat_id, user_id, last_read_seq, version: 1, notification_level: 'all', is_pinned: false,
  updated_at: '2026-10-29T00:00:00Z', joined_at: '2026-10-29T00:00:00Z', inbox_published_at: '2026-10-29T00:00:00Z',
})
const chatRow = (id: string, kind: 'group' | 'dm' | 'topic', source_chat_id: string | null = null) => ({
  id, public_id: null, kind, status: 'active', name: kind === 'dm' ? null : id, avatar_url: null, created_at: '2026-10-29T00:00:00Z',
  last_message_at: '2026-11-01T00:00:00Z', last_message_preview: null, next_message_seq: 2, pinned_message_id: null, source_chat_id, source_message_id: null,
})
const preview = (chat_id: string, seq: number, text: string, sender = PEER) => ({
  chat_id, id: `${chat_id}-m${seq}`, created_at: `2026-11-0${seq}T00:00:00Z`, preview: text, seq, content_type: 'text', sender_user_id: sender, client_message_id: `c${seq}`,
})
const kindOf = (id: string) => id.startsWith('d-') ? 'dm' : id.startsWith('t-') ? 'topic' : 'group'
// What my_list returns for a row: the conversation, my seat in it, and its line.
const listRow = (id: string, latest: number, head: number | null, fields: Record<string, unknown> = {}) => ({
  chat: chatRow(id, kindOf(id), id.startsWith('t-') ? 'g-1' : null), membership: seat(id, ME),
  latest_seq: latest, head_seq: head, first_unread: null, calls: 0, first_call: null, preview: preview(id, latest, 'old'), ...fields,
})
beforeEach(() => {
  calls.length = 0
  failing.clear()
  bodiless.clear()
  Object.assign(slow, { wholeMs: 0, inFlight: 0, maxInFlight: 0 })
  rowsByKey.clear()
  rowsByKey.set('active_members', [seat('g-1', ME), seat('t-1', ME), seat('d-1', ME), seat('d-1', PEER)])
  rowsByKey.set('chats', [chatRow('g-1', 'group'), chatRow('t-1', 'topic', 'g-1'), chatRow('d-1', 'dm')])
  rowsByKey.set('rpc:my_list', [listRow('g-1', 1, 4), listRow('t-1', 1, 4), listRow('d-1', 1, null)])
})
const signal = () => new AbortController().signal
const lineReads = () => calls.filter(call => call.key === 'rpc:my_list').map(call => [...(call.ids ?? [])].sort())

async function started() {
  const projection = createChatProjection(ME)
  await projection.hydrate('5', signal())
  calls.length = 0
  return projection
}
const row = (rows: Awaited<ReturnType<ReturnType<typeof createChatProjection>['applyChannel']>>, id: string) => rows!.find(item => item.id === id)!

// What the message store may keep comes from these cells (one path; the account log writes nothing to it): leaving
// a conversation says "no seat" for it; archiving it keeps my seat, and with it the history.
describe('the message store hears my seat from the cells', () => {
  const seats = (chatId: string) => stored.writes.flatMap(write => {
    const access = (write as { type?: string; access?: { chatId: string; ownMember?: boolean } }).access
    return write.type === 'chatAccess' && access?.chatId === chatId && access.ownMember !== undefined ? [access.ownMember] : []
  })
  it('a conversation I left says no seat; one archived says nothing about my seat', async () => {
    const projection = await started()
    stored.writes.length = 0
    await projection.applyChannel([{ kind: 'gone', chat_id: 'g-1', archived: true, seat: 'kept', list_v: '1' }], '5', signal())
    await projection.applyChannel([{ kind: 'gone', chat_id: 'd-1', archived: false, seat: 'gone', list_v: '1' }], '5', signal())
    expect(seats('g-1')).toEqual([])
    expect(seats('d-1')).toEqual([false])
  })
})

describe('channel payloads → list-line events', () => {
  it('a topic\'s head goes to the topic\'s line, as of the group\'s head_seq; @all and mine are read off the event', () => {
    const head = { chat_id: 'g-1', topic_id: 't-1', head_seq: 9, seq: 3, message_id: 'm', sender_user_id: ME, created_at: 'x', preview: {}, calls: ['*'] }
    expect(readHeadChannelEvent('g-1', 'head', head, ME)).toEqual([
      { kind: 'head_gap', group_id: 'g-1', head_seq: 9 },
      { kind: 'news', chat_id: 't-1', order: 9, seq: 3, message_id: 'm', mine: true, calls_me: true, preview: {}, topic_of: 'g-1' },
    ])
    expect(readHeadChannelEvent('g-1', 'row', { chat_id: 'g-1', head_seq: 10 }, ME)).toEqual([
      { kind: 'head_gap', group_id: 'g-1', head_seq: 10 }, { kind: 'reread', chat_ids: ['g-1'] },
    ])
    // A topic's row (made, renamed, archived, a seat) names its group: the group's topic list reads that topic again.
    expect(readHeadChannelEvent('g-1', 'row', { chat_id: 'g-1', topic_id: 't-1', head_seq: 11 }, ME)).toEqual([
      { kind: 'head_gap', group_id: 'g-1', head_seq: 11 }, { kind: 'reread', chat_ids: ['t-1'], topic_of: 'g-1' },
    ])
  })
  it('my channel: a whisper I sent and a pin change no line; read, list and row do', () => {
    expect(readUserChannelEvent('sent', { chat_id: 'd-1', ev: 3, row: { id: 'm', seq: 3, is_whisper: true } }, ME)).toEqual([])
    // Pin and mute carry the seat's settings version (its read version rides along, unchanged); every `self` its list_v.
    expect(readUserChannelEvent('self', { chat_id: 'd-1', kind: 'pin', value: true, version: 2, settings_version: 4, list_v: '7' }, ME)).toEqual([{ kind: 'seat', chat_id: 'd-1', list_v: '7', settings_version: 4, is_pinned: true }])
    expect(readUserChannelEvent('self', { chat_id: 'd-1', kind: 'mute', value: 'none', version: 2, settings_version: 5, list_v: '8' }, ME)).toEqual([{ kind: 'seat', chat_id: 'd-1', list_v: '8', settings_version: 5, notification_level: 'none' }])
    expect(() => readUserChannelEvent('self', { chat_id: 'd-1', kind: 'pin', value: true, version: 2, list_v: '7' }, ME)).toThrow('settings_version')
    expect(readUserChannelEvent('self', { chat_id: 'd-1', kind: 'read', value: 7, version: 2, list_v: '9' }, ME)).toEqual([{ kind: 'read', chat_id: 'd-1', last_read_seq: 7, version: 2, list_v: '9' }])
    // joined with its value left out (the size rule, the per-commit cap): read it.
    expect(readUserChannelEvent('list', { chat_id: 'g-2', kind: 'joined', list_v: '3', read: true }, ME)).toEqual([{ kind: 'reread', chat_ids: ['g-2'], list_v: '3' }])
    // @@@list-kinds: the row left my list, nothing to read; left and removed take my seat with it, the others keep it.
    expect(readUserChannelEvent('list', { chat_id: 'g-2', kind: 'left', list_v: '4' }, ME)).toEqual([{ kind: 'gone', chat_id: 'g-2', archived: false, seat: 'gone', list_v: '4' }])
    expect(readUserChannelEvent('list', { chat_id: 'g-2', kind: 'removed', list_v: '4' }, ME)).toEqual([{ kind: 'gone', chat_id: 'g-2', archived: false, seat: 'gone', list_v: '4' }])
    expect(readUserChannelEvent('list', { chat_id: 'g-2', kind: 'archived', list_v: '4' }, ME)).toEqual([{ kind: 'gone', chat_id: 'g-2', archived: true, seat: 'kept', list_v: '4' }])
    expect(readUserChannelEvent('list', { chat_id: 'd-2', kind: 'closed', list_v: '4' }, ME)).toEqual([{ kind: 'gone', chat_id: 'd-2', archived: false, seat: 'kept', list_v: '4' }])
    expect(readUserChannelEvent('list', { chat_id: 'd-2', kind: 'offline', list_v: '4' }, ME)).toEqual([{ kind: 'gone', chat_id: 'd-2', archived: false, seat: 'kept', list_v: '4' }])
    expect(() => readUserChannelEvent('list', { chat_id: 'g-2', kind: 'vanished', list_v: '4' }, ME)).toThrow('unknown kind')
    expect(() => readUserChannelEvent('list', { chat_id: 'g-2', kind: 'toString', list_v: '4' }, ME)).toThrow('unknown kind')
    expect(readUserChannelEvent('row', { chat_id: 'd-1', list_v: '5', read: true }, ME)).toEqual([{ kind: 'reread', chat_ids: ['d-1'], list_v: '5' }])
    // aa5b596 channel samples, step 20: activity carries its revision.
    expect(readUserChannelEvent('self', { chat_id: 'n-1', kind: 'activity', value: '2026-11-29T10:30:00Z', version: 41, list_v: '6' }, ME))
      .toEqual([{ kind: 'seat', chat_id: 'n-1', list_v: '6', activity: { at: '2026-11-29T10:30:00Z', revision: '41' } }])
    expect(() => readUserChannelEvent('self', { chat_id: 'n-1', kind: 'activity', value: '2026-11-29T10:30:00Z', version: null, list_v: '6' }, ME)).toThrow('revision')
    // Sample step 18: my agent's message carries only its layer; my own whisper's copy carries its row.
    expect(readUserChannelEvent('sent', { seq: 4, chat_id: 'd-1', preview: { content_type: 'text', preview: 'sent by my agent' },
      message_id: 'm-4', agent_sender: { id: null, name: 'Sample Agent' } }, ME))
      .toEqual([{ kind: 'sent', chat_id: 'd-1', seq: 4, message_id: 'm-4', preview: { content_type: 'text', preview: 'sent by my agent' } }])
    expect(readUserChannelEvent('call', { chat_id: 'd-1', ev: 3, reason: 'peer', row: { id: 'm', seq: 3 }, preview: {} }, ME))
      .toEqual([{ kind: 'call', chat_id: 'd-1', seq: 3, message_id: 'm', explicit: false, preview: {} }])
  })
  it('a payload outside the contract fails loudly', () => {
    expect(() => readHeadChannelEvent('g-1', 'head', { chat_id: 'g-2', head_seq: 1 }, ME)).toThrow('another group')
    expect(() => readHeadChannelEvent('g-1', 'head', { chat_id: 'g-1', head_seq: 1, seq: 1, message_id: 'm', preview: {} }, ME)).toThrow('requires calls')
    expect(() => readUserChannelEvent('call', { chat_id: 'd-1', ev: 1, reason: 'peer', row: { id: 'm', seq: 1 } }, ME)).toThrow('preview')
    expect(() => readUserChannelEvent('call', { chat_id: 'd-1', ev: 1, row: { id: 'm', seq: 1 }, preview: {} }, ME)).toThrow('reason')
    expect(() => readUserChannelEvent('call', { chat_id: 'd-1', ev: 1, reason: 'vibes', row: { id: 'm', seq: 1 }, preview: {} }, ME)).toThrow('unknown reason')
    expect(() => readUserChannelEvent('mystery', { chat_id: 'd-1' }, ME)).toThrow('unknown')
  })
})

describe('which channels the list is on', () => {
  it('a group\'s head channel is joined, and standing reads nothing (@@@back-read); a group gone is left', () => {
    const open = new Map<string, { onSubscribed: () => void }>()
    const applied: LineEvent[][] = []
    const channels = attachListChannels(ME, {
      subscribe: (topic, event, _onEvent, options) => { if (event === 'head' && topic.startsWith('chat:')) open.set(topic, options); return `${topic}#${event}` },
      unsubscribe: (handle: string) => { if (handle.endsWith('#head')) open.delete(handle.slice(0, -'#head'.length)) },
    }, events => applied.push(events), () => { throw new Error("no whole read here") })
    channels.groups(['g-1'])
    expect([...open.keys()]).toEqual(['chat:g-1:head'])
    open.get('chat:g-1:head')!.onSubscribed()
    expect(applied).toEqual([])
    channels.groups([])
    expect([...open.keys()]).toEqual([])
    channels.stop()
  })

  // The projection attached before the list is read (as the app starts): the head channels follow the rows however they
  // arrive. A regression of #4182 joined no head at startup, so a group whose row never changed missed its messages.
  const attached = (projection: ReturnType<typeof createChatProjection>) => {
    const heads = new Set<string>()
    const detach = projection.attach({
      subscribe: () => () => undefined,
      cursor: () => '5',
      signal,
      publish: async () => undefined,
      topics: {
        subscribe: (topic: string, event: string) => { if (event === 'head' && topic.startsWith('chat:')) heads.add(topic); return `${topic}#${event}` },
        unsubscribe: (handle: string) => { if (handle.endsWith('#head')) heads.delete(handle.slice(0, -'#head'.length)) },
      },
    } as never)
    return { heads, detach }
  }

  it('a group in the list read after attach has its head joined, though its row never changes', async () => {
    const projection = createChatProjection(ME)
    const { heads, detach } = attached(projection)
    expect([...heads]).toEqual([])
    await projection.hydrate('5', signal())
    expect([...heads]).toEqual(['chat:g-1:head'])
    detach()
  })

  it('a group that joins the list later has its head joined', async () => {
    const projection = createChatProjection(ME)
    const { heads, detach } = attached(projection)
    await projection.hydrate('5', signal())
    rowsByKey.set('active_members', [...rowsByKey.get('active_members')!, seat('g-2', ME)])
    rowsByKey.set('chats', [...rowsByKey.get('chats')!, chatRow('g-2', 'group')])
    rowsByKey.set('rpc:my_list', [...rowsByKey.get('rpc:my_list')!, listRow('g-2', 1, 1)])
    await projection.applyChannel([{ kind: 'reread', chat_ids: ['g-2'] }], '5', signal())
    expect([...heads].sort()).toEqual(['chat:g-1:head', 'chat:g-2:head'])
    detach()
  })
})

describe('list lines from channel events', () => {
  const news = (chat_id: string, order: number, seq: number, text: string, extra: Partial<Extract<LineEvent, { kind: 'news' }>> = {}): LineEvent =>
    ({ kind: 'news', chat_id, order, seq, message_id: `${chat_id}-m${seq}`, mine: false, calls_me: false, preview: preview(chat_id, seq, text), ...extra })

  it('a group\'s head: the row\'s preview, order and unread move, with no request', async () => {
    const projection = await started()
    const rows = await projection.applyChannel([{ kind: 'head_gap', group_id: 'g-1', head_seq: 5 }, news('g-1', 5, 2, 'hello')], '5', signal())
    expect(row(rows, 'g-1')).toMatchObject({ last_message_preview: 'hello', first_unread: { message_id: 'g-1-m2', seq: 2 }, calls: 0, next_message_seq: 3 })
    expect(rows![0]!.id).toBe('g-1')
    expect(calls).toEqual([])
  })

  it('a direct message calling me: unread, one call, its preview; a whisper to me in a group leaves the preview to the head', async () => {
    const projection = await started()
    let rows = await projection.applyChannel([{ kind: 'call', chat_id: 'd-1', seq: 2, message_id: 'd-1-m2', explicit: false, preview: preview('d-1', 2, 'hi me') }], '5', signal())
    expect(row(rows, 'd-1')).toMatchObject({ last_message_preview: 'hi me', first_unread: { message_id: 'd-1-m2', seq: 2 }, calls: 1, first_call: null })
    rows = await projection.applyChannel([{ kind: 'call', chat_id: 'g-1', seq: 2, message_id: 'g-1-m2', explicit: true, preview: preview('g-1', 2, 'not here') }], '5', signal())
    expect(row(rows, 'g-1')).toMatchObject({ last_message_preview: 'old', first_unread: { message_id: 'g-1-m2', seq: 2 }, calls: 1, first_call: { message_id: 'g-1-m2', seq: 2 } })
    expect(calls).toEqual([])
  })

  it('a group head names whom it calls: me or everyone is a call; my own message calling everyone is not', async () => {
    const projection = await started()
    let rows = await projection.applyChannel([news('g-1', 5, 2, 'hey @me', { calls_me: true })], '5', signal())
    expect(row(rows, 'g-1')).toMatchObject({ first_unread: { message_id: 'g-1-m2', seq: 2 }, calls: 1, first_call: { message_id: 'g-1-m2', seq: 2 } })
    rows = await projection.applyChannel([news('t-1', 6, 2, '@all from me', { mine: true, calls_me: true })], '5', signal())
    expect(row(rows, 't-1')).toMatchObject({ first_unread: null, calls: 0 })
    expect(calls).toEqual([])
  })

  it('my agent\'s message for me: a direct conversation takes it as mine, a group waits for its head', async () => {
    const projection = await started()
    const rows = await projection.applyChannel([
      { kind: 'sent', chat_id: 'd-1', seq: 2, message_id: 'd-1-m2', preview: preview('d-1', 2, 'from my agent', ME) },
      { kind: 'sent', chat_id: 'g-1', seq: 2, message_id: 'g-1-m2', preview: null },
    ], '5', signal())
    expect(row(rows, 'd-1')).toMatchObject({ last_message_preview: 'from my agent', first_unread: null })
    expect(row(rows, 'g-1')).toMatchObject({ last_message_preview: 'old' })
    await expect(projection.applyChannel([{ kind: 'sent', chat_id: 'd-1', seq: 3, message_id: 'd-1-m3', preview: null }], '5', signal()))
      .rejects.toThrow('requires its preview')
  })

  it('a read: to the tail clears the row in place; short of it, one my_list for that row', async () => {
    const projection = await started()
    await projection.applyChannel([news('g-1', 5, 2, 'a'), news('g-1', 6, 3, 'b')], '5', signal())
    let rows = await projection.applyChannel([{ kind: 'read', chat_id: 'g-1', last_read_seq: 3, version: 9, list_v: '1' }], '5', signal())
    expect(row(rows, 'g-1')).toMatchObject({ first_unread: null, calls: 0, first_call: null })
    expect(calls).toEqual([])
    await projection.applyChannel([news('d-1', 2, 2, 'x'), news('d-1', 3, 3, 'y')], '5', signal())
    rowsByKey.set('rpc:my_list', [listRow('d-1', 3, null, { membership: { ...seat('d-1', ME), list_v: '1' }, first_unread: { message_id: 'd-1-m3', seq: 3 } })])
    rows = await projection.applyChannel([{ kind: 'read', chat_id: 'd-1', last_read_seq: 2, version: 9, list_v: '1' }], '5', signal())
    expect(lineReads()).toEqual([['d-1']])
    expect(row(rows, 'd-1')).toMatchObject({ first_unread: { message_id: 'd-1-m3', seq: 3 } })
  })

  it('my read moves my seat: the next message from someone else is unread again, over the store\'s own read of the row', async () => {
    const projection = await started()
    await projection.applyChannel([news('g-1', 5, 2, 'a'), news('g-1', 6, 3, 'b')], '5', signal())
    let rows = await projection.applyChannel([{ kind: 'read', chat_id: 'g-1', last_read_seq: 3, version: 9, list_v: '1' }], '5', signal())
    expect(row(rows, 'g-1')).toMatchObject({ last_read_seq: 3, read_state_version: 9, first_unread: null })
    // The store read the row to 3 itself (its optimistic tuple, one version past the seat it read).
    const local = { ...row(rows, 'g-1')!, read_state_version: 10 }
    rows = await projection.applyChannel([news('g-1', 7, 4, 'after I left')], '5', signal())
    const [shown] = mergeFetchedChatsPreservingActiveLocal([row(rows, 'g-1')!], [local], null)
    expect(shown).toMatchObject({ last_read_seq: 3, first_unread: { message_id: 'g-1-m4', seq: 4 } })
    expect(calls).toEqual([])
  })

  it('a read to the newest message I can see clears the row in place, though whispers I cannot see come after it', async () => {
    // my_list' latest_seq is an upper bound: seqs 4 and 5 are whispers between others. What I can see ends at 3.
    rowsByKey.set('rpc:my_list', [listRow('g-1', 5, 4, { preview: preview('g-1', 3, 'last I can see'),
      first_unread: { message_id: 'g-1-m3', seq: 3 }, calls: 1 }), listRow('t-1', 1, 4), listRow('d-1', 1, null)])
    const projection = await started()
    const rows = await projection.applyChannel([{ kind: 'read', chat_id: 'g-1', last_read_seq: 3, version: 9, list_v: '1' }], '5', signal())
    expect(row(rows, 'g-1')).toMatchObject({ first_unread: null, calls: 0, first_call: null })
    expect(calls).toEqual([])
  })

  it('a head_seq gap re-reads the group and its topics, and the event is not applied on top', async () => {
    const projection = await started()
    rowsByKey.set('rpc:my_list', [listRow('g-1', 3, 7), listRow('t-1', 2, 7)])
    const rows = await projection.applyChannel([{ kind: 'head_gap', group_id: 'g-1', head_seq: 7 }, news('t-1', 7, 2, 'skipped ahead')], '5', signal())
    expect(lineReads()).toEqual([['g-1', 't-1']])
    expect(row(rows, 't-1')).toMatchObject({ last_message_preview: 'old', next_message_seq: 3 })
  })

  it('after a row event the next head is not a gap; a read and an event at one number: the read wins', async () => {
    const projection = await started()
    rowsByKey.set('rpc:my_list', [listRow('g-1', 1, 5, { preview: preview('g-1', 1, 'renamed') })])
    await projection.applyChannel([{ kind: 'head_gap', group_id: 'g-1', head_seq: 5 }, { kind: 'reread', chat_ids: ['g-1'] }], '5', signal())
    calls.length = 0
    const rows = await projection.applyChannel([{ kind: 'head_gap', group_id: 'g-1', head_seq: 6 }, news('g-1', 6, 2, 'next')], '5', signal())
    expect(calls).toEqual([])
    expect(row(rows, 'g-1')).toMatchObject({ last_message_preview: 'next' })
  })

  it('a recall re-read replaces the read before it at the same number (a deletion does not move it)', async () => {
    const projection = await started()
    rowsByKey.set('rpc:my_list', [listRow('d-1', 2, null, { preview: preview('d-1', 2, 'oops'), calls: 1, first_unread: { message_id: 'd-1-m2', seq: 2 } })])
    await projection.applyChannel([{ kind: 'reread', chat_ids: ['d-1'] }], '5', signal())
    rowsByKey.set('rpc:my_list', [listRow('d-1', 2, null, { preview: preview('d-1', 1, 'before it') })])
    const rows = await projection.applyChannel([{ kind: 'reread', chat_ids: ['d-1'] }], '5', signal())
    expect(row(rows, 'd-1')).toMatchObject({ last_message_preview: 'before it', calls: 0, first_unread: null })
  })

  it('history cleared on another device: the row has no preview, not the conversation\'s shared last message', async () => {
    rowsByKey.set('chats', rowsByKey.get('chats')!.map(chat => chat.id === 'g-1' ? { ...chat, last_message_preview: 'shared last message' } : chat))
    const projection = await started()
    rowsByKey.set('rpc:my_list', [listRow('g-1', 1, 5, { preview: null })])
    const rows = await projection.applyChannel([{ kind: 'reread', chat_ids: ['g-1'] }], '5', signal())
    expect(row(rows, 'g-1')).toMatchObject({ last_message_preview: null, last_message_at: null, first_unread: null })
  })

  it('a re-read row my_list no longer lists leaves the list (my agent archived): the server lists none', async () => {
    const projection = await started()
    rowsByKey.set('rpc:my_list', (rowsByKey.get('rpc:my_list') ?? []).filter(listed => (listed.chat as { id: string }).id !== 'g-1'))
    const rows = await projection.applyChannel([{ kind: 'reread', chat_ids: ['g-1'] }], '5', signal())
    expect(rows!.some(chat => chat.id === 'g-1')).toBe(false)
  })

  it('a conversation that left my list on my channel is dropped as it says, with no read', async () => {
    const projection = await started()
    calls.length = 0
    const rows = await projection.applyChannel([{ kind: 'gone', chat_id: 'g-1', archived: false, seat: 'gone', list_v: '1' }], '5', signal())
    expect(rows!.some(chat => chat.id === 'g-1')).toBe(false)
    expect(calls).toEqual([])
  })

  it('I delete a conversation from my list on another device: `closed` takes its row off this list, my seat and its messages stay', async () => {
    const projection = await started()
    calls.length = 0
    const rows = await projection.applyChannel(readUserChannelEvent('list', { chat_id: 'd-1', kind: 'closed', list_v: '1' }, ME), '5', signal())
    expect(rows!.some(chat => chat.id === 'd-1')).toBe(false)
    expect(projection.isMembershipRevoked('d-1')).toBe(false)
    expect(calls).toEqual([])
  })

  it('an alias edit writes my name for the group from the event, with no read', async () => {
    const projection = await started()
    calls.length = 0
    const rows = await projection.advance([{ revision: '6', event: 'chat_meta_changed', chatId: 'g-1', entityId: null, alias: { alias: 'Mine' } }], '6', signal())
    expect(row(rows, 'g-1')).toMatchObject({ alias: 'Mine' })
    expect(calls).toEqual([])
  })

  it('a removal in the account log writes removed_at into the identity held, with no read', async () => {
    const projection = await started()
    expect(toProjectionOperations([{ revision: '6', event: 'agent_changed', payload: { agent_user_id: PEER, removed_at: '2026-12-01T00:00:00Z' } }]))
      .toEqual([{ revision: '6', event: 'agent_changed', chatId: null, entityId: PEER, removedAt: '2026-12-01T00:00:00Z' }])
    await projection.advance([{ revision: '6', event: 'agent_changed', chatId: null, entityId: PEER, removedAt: '2026-12-01T00:00:00Z' }], '6', signal())
    expect(projection.identities().find(identity => identity.id === PEER)).toMatchObject({ removed_at: '2026-12-01T00:00:00Z' })
    expect(calls).toEqual([])
  })

  it('an answer with no body is a failed read, not an empty list: the row stays and waits on its clock', async () => {
    const projection = await started()
    bodiless.add('g-1')
    await expect(projection.applyChannel([{ kind: 'reread', chat_ids: ['g-1'] }], '5', signal())).rejects.toThrow("my_list answered without a whole list")
    bodiless.clear()
    const rows = await projection.applyChannel([{ kind: 'reread', chat_ids: ['d-1'] }], '5', signal())
    expect(rows!.some(chat => chat.id === 'g-1')).toBe(true)
  })

  it('a group roster change on its head channel re-reads that roster once per version; the roster lists the new member', async () => {
    expect(readHeadChannelEvent('g-1', 'roster', { chat_id: 'g-1', v: 2 }, ME)).toEqual([{ kind: 'roster', chat_id: 'g-1', v: 2 }])
    const projection = await started()
    rowsByKey.set('active_members', [...rowsByKey.get('active_members')!, seat('g-1', PEER)])
    await projection.applyChannel([{ kind: 'roster', chat_id: 'g-1', v: 2 }], '5', signal())
    expect(calls.filter(call => call.key === 'rpc:list_rosters').map(call => call.ids)).toEqual([['g-1']])
    expect(projection.rosters().get('g-1')?.seats.map(seat => seat.user_id)).toContain(PEER)
    calls.length = 0
    await projection.applyChannel([{ kind: 'roster', chat_id: 'g-1', v: 1 }], '5', signal())
    expect(calls.filter(call => call.key === 'rpc:list_rosters')).toEqual([])
  })

  // @@@roster-changes — who sits in a room is said from its roster cell, once the rows are published; the account log's
  // chat_members_changed is not read for it.
  it('a roster read again says whose seat came, left or changed; its first read and an unchanged one say nothing', async () => {
    const said: Array<{ chatId: string; memberId: string; left: boolean }> = []
    const stop = subscribeRosterChanges((_viewer, changes) => { said.push(...changes) })
    const projection = await started()
    expect(said).toEqual([]) // the first read of every roster: nothing was held to differ from
    rowsByKey.set('active_members', [...rowsByKey.get('active_members')!, seat('g-1', PEER)])
    await projection.applyChannel([{ kind: 'roster', chat_id: 'g-1', v: 2 }], '5', signal())
    expect(said).toEqual([{ chatId: 'g-1', memberId: PEER, left: false }])
    said.length = 0
    rowsByKey.set('active_members', [...rowsByKey.get('active_members')!.filter(row => !(row.chat_id === 'g-1' && row.user_id === PEER)),
      seat('g-1', 'p-2'), seat('g-1', 'p-3')])
    await projection.applyChannel([{ kind: 'roster', chat_id: 'g-1', v: 3 }], '5', signal())
    expect(said).toEqual([{ chatId: 'g-1', memberId: 'p-2', left: false }, { chatId: 'g-1', memberId: 'p-3', left: false }, { chatId: 'g-1', memberId: PEER, left: true }])
    said.length = 0
    await projection.applyChannel([{ kind: 'reread', chat_ids: ['g-1'] }], '5', signal()) // a row read moves no seat
    expect(said).toEqual([])
    stop()
  })

  // A topic has no `roster` on the head: its seats changing comes as its row there.
  it('a topic\'s row on its group\'s head reads the topic\'s roster again when it is held, and says who came', async () => {
    const said: Array<{ chatId: string; memberId: string; left: boolean }> = []
    const stop = subscribeRosterChanges((_viewer, changes) => { said.push(...changes) })
    const projection = await started()
    await projection.applyChannel([{ kind: 'roster', chat_id: 't-1', v: 1 }], '5', signal()) // the topic's roster held
    calls.length = 0
    rowsByKey.set('active_members', [...rowsByKey.get('active_members')!, seat('t-1', PEER)])
    await projection.applyChannel([{ kind: 'reread', chat_ids: ['t-1'], topic_of: 'g-1' }], '5', signal())
    expect(calls.filter(call => call.key === 'rpc:list_rosters').map(call => call.ids)).toEqual([['t-1']])
    expect(said).toEqual([{ chatId: 't-1', memberId: PEER, left: false }])
    stop()
  })

  it('re-reading a row is one request in one wave: my_list carries its conversation and my seat', async () => {
    const projection = await started()
    rowsByKey.set('rpc:my_list', [listRow('g-1', 1, 5, { preview: preview('g-1', 1, 'renamed meanwhile') })])
    rowsByKey.set('chats', rowsByKey.get('chats')!.map(chat => chat.id === 'g-1' ? { ...chat, name: 'stale name' } : chat))
    const rows = await projection.applyChannel([{ kind: 'reread', chat_ids: ['g-1'] }], '5', signal())
    expect(calls.map(call => call.key)).toEqual(['rpc:my_list'])
    expect(projection.ledger().at(-1)).toMatchObject({ ok: true, trigger: ['channel'], requests: 1, waves: 1 })
    expect(row(rows, 'g-1')).toMatchObject({ name: 'g-1', last_message_preview: 'renamed meanwhile' })
  })

  it('a new direct conversation joined on my channel is read whole in two waves (its seats with the row)', async () => {
    // Seen on the product: list joined for a new DM arrived as the account stream's agent_changed for its peer; the
    // row read its line and chat, then my seat, then the peer, then the alias — four waves, past the wave budget.
    const projection = await started()
    rowsByKey.set('active_members', [...rowsByKey.get('active_members')!, seat('d-new', ME), seat('d-new', 'u-agent')])
    rowsByKey.set('chats', [...rowsByKey.get('chats')!, chatRow('d-new', 'dm')])
    rowsByKey.set('rpc:my_list', [listRow('d-new', 1, null, { preview: preview('d-new', 1, 'hello from the agent', 'u-agent') })])
    const rows = await projection.applyChannel([{ kind: 'reread', chat_ids: ['d-new'] }], '5', signal())
    expect(row(rows, 'd-new')).toMatchObject({ peer_user_id: 'u-agent', last_message_preview: 'hello from the agent' })
    const entry = projection.ledger().at(-1)!
    expect(entry).toMatchObject({ ok: true, trigger: ['channel'] })
    expect(entry.waves).toBeLessThanOrEqual(2)
  })

  it('pin and mute from another device land in my seat with no request; an older list version does not undo them', async () => {
    const projection = await started()
    const rows = await projection.applyChannel([{ kind: 'seat', chat_id: 'g-1', list_v: '1', settings_version: 2, is_pinned: true }, { kind: 'seat', chat_id: 'g-1', list_v: '2', settings_version: 3, notification_level: 'none' }], '5', signal())
    expect(row(rows, 'g-1')).toMatchObject({ is_pinned: true, notification_level: 'none', is_muted: true })
    expect(await projection.applyChannel([{ kind: 'seat', chat_id: 'g-1', list_v: '1', settings_version: 2, is_pinned: false }], '5', signal())).toBeNull()
    expect(row(projection.current(), 'g-1')).toMatchObject({ is_pinned: true })
    expect(calls).toEqual([])
  })

  it('my activity from another device lands in my seat with no request; an older activity does not undo a newer one', async () => {
    const projection = await started()
    const rows = await projection.applyChannel([{ kind: 'seat', chat_id: 'd-1', list_v: '2', activity: { at: '2026-11-29T10:05:00Z', revision: '41' } }], '5', signal())
    expect(row(rows, 'd-1')).toMatchObject({ native_personal_activity_at: '2026-11-29T10:05:00Z' })
    await projection.applyChannel([{ kind: 'seat', chat_id: 'd-1', list_v: '1', activity: { at: '2026-11-29T09:00:00Z', revision: '40' } }], '5', signal())
    expect(row(projection.current(), 'd-1')).toMatchObject({ native_personal_activity_at: '2026-11-29T10:05:00Z' })
    expect(calls).toEqual([])
  })

  // A message deleted or recalled that is not the latest: its row names its seq (head row / user: row).
  it.each([
    ['it was in my unread: the row is read again', 5, 4, [['d-1']]],
    ['it is what the row shows: the row is read again', 4, 4, [['d-1']]],
    ['I had read it and the row shows another: nothing to read', 4, 2, []],
  ] as const)('a deletion by seq — %s', async (_name, latest, deleted, reads) => {
    rowsByKey.set('rpc:my_list', [listRow('g-1', 1, 4), listRow('t-1', 1, 4),
      listRow('d-1', latest, null, { membership: seat('d-1', ME, 3) })])
    rowsByKey.set('active_members', [seat('g-1', ME), seat('t-1', ME), seat('d-1', ME, 3), seat('d-1', PEER)])
    const projection = await started()
    // The deletion moved my seat's list version: the server's row is at it now.
    rowsByKey.set('rpc:my_list', [listRow('g-1', 1, 4), listRow('t-1', 1, 4),
      listRow('d-1', latest, null, { membership: { ...seat('d-1', ME, 3), list_v: '1' } })])
    // R5 with its row left out (read: true): the seq rule decides whether to read, as before the row carried values.
    const payload = { chat_id: 'd-1', seq: deleted, list_v: '1', read: true }
    expect(readUserChannelEvent('row', payload, ME)).toEqual([{ kind: 'reread', chat_ids: ['d-1'], list_v: '1', seq: deleted }])
    await projection.applyChannel(readUserChannelEvent('row', payload, ME), '5', signal())
    expect(lineReads()).toEqual(reads)
  })

  it('a head row with a seq names it too; one without is read as before', () => {
    expect(readHeadChannelEvent('g-1', 'row', { chat_id: 'g-1', topic_id: 't-1', head_seq: 5, seq: 2 }, ME))
      .toEqual([{ kind: 'head_gap', group_id: 'g-1', head_seq: 5 }, { kind: 'reread', chat_ids: ['t-1'], seq: 2, topic_of: 'g-1' }])
    expect(readHeadChannelEvent('g-1', 'row', { chat_id: 'g-1', head_seq: 5 }, ME))
      .toEqual([{ kind: 'head_gap', group_id: 'g-1', head_seq: 5 }, { kind: 'reread', chat_ids: ['g-1'] }])
  })

  it('a line never read yet is read, not guessed', async () => {
    const projection = await started()
    rowsByKey.set('active_members', [...rowsByKey.get('active_members')!, seat('g-2', ME)])
    rowsByKey.set('chats', [...rowsByKey.get('chats')!, chatRow('g-2', 'group')])
    rowsByKey.set('rpc:my_list', [listRow('g-2', 4, 9)])
    await projection.applyChannel([news('g-2', 9, 4, 'first')], '5', signal())
    expect(lineReads()).toEqual([['g-2']])
  })

  // @@@topic-lines
  it('a topic of my group I hold no seat in is read once; its later messages read nothing (the topic list counts them)', async () => {
    const projection = await started()
    await projection.applyChannel([news('t-2', 6, 1, 'one', { topic_of: 'g-1' })], '5', signal())
    expect(lineReads()).toEqual([['t-2']])
    calls.length = 0
    await projection.applyChannel([news('t-2', 7, 2, 'two', { topic_of: 'g-1' }), news('t-2', 8, 3, 'three', { topic_of: 'g-1' })], '5', signal())
    expect(lineReads()).toEqual([])
  })
})

// @@@message-arrivals
// @@@list-v — contract v3: my channel's `row` and `list joined` carry my whole row, a group's head `row` the line's shared
// half (§1–§3). Each is written as a read of it would be, with no read, as of its version: head_seq per group, list_v
// per seat (§4). A read that is older than what an event applied is old as a whole.
describe('list events carry their value (contract v3)', () => {
  const SHARED = ['id', 'kind', 'status', 'public_id', 'name', 'avatar_url', 'created_at', 'source_chat_id', 'next_message_seq',
    'pinned_message_id', 'latest_seq', 'head_seq', 'preview'] as const
  /** What my_list answers for this row with my seat at `listV`: the value my channel carries. */
  const myRow = (listed: Record<string, unknown>, listV: string) => {
    const answer = myListAnswer([{ ...listed, membership: { ...(listed.membership as object), list_v: listV } }] as never, undefined,
      rowsByKey.get('active_members') ?? [], ME)
    return { row: answer.rows[0] as Record<string, unknown>, people: answer.people }
  }
  /** The row's shared half, null keys absent (§0). */
  const sharedOf = (listed: Record<string, unknown>) => Object.fromEntries(Object.entries(myRow(listed, '0').row)
    .filter(([key, value]) => (SHARED as readonly string[]).includes(key) && value != null))
  const headRow = (payload: Record<string, unknown>) => readHeadChannelEvent('g-1', 'row', { chat_id: 'g-1', ...payload }, ME)
  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

  it('R3 a group renamed: its line is written from the head row with no read, and my unread stays', async () => {
    rowsByKey.set('rpc:my_list', [listRow('g-1', 2, 4, { preview: preview('g-1', 2, 'call'), calls: 1, first_unread: { message_id: 'g-1-m2', seq: 2 } }),
      listRow('t-1', 1, 4), listRow('d-1', 1, null)])
    const projection = await started()
    const line = { ...sharedOf(listRow('g-1', 2, 5, { preview: preview('g-1', 2, 'call') })), name: 'Renamed' }
    const rows = await projection.applyChannel(headRow({ head_seq: 5, line }), '5', signal())
    expect(calls).toEqual([])
    expect(row(rows, 'g-1')).toMatchObject({ name: 'Renamed', calls: 1, first_unread: { message_id: 'g-1-m2', seq: 2 }, last_message_preview: 'call' })
  })

  it('a line at or below the head_seq held changes nothing; a line I do not hold is not made, and nothing is read', async () => {
    const projection = await started()
    const rows = await projection.applyChannel(headRow({ head_seq: 4, line: { ...sharedOf(listRow('g-1', 1, 4)), name: 'Old news' } }), '5', signal())
    expect(rows === null || row(rows, 'g-1').name === 'g-1').toBe(true)
    const topic = { ...sharedOf(listRow('t-9', 1, 5)), id: 't-9', source_chat_id: 'g-1' }
    const after = await projection.applyChannel(headRow({ topic_id: 't-9', head_seq: 5, line: topic }), '5', signal())
    expect((after ?? projection.current()).some(item => item.id === 't-9')).toBe(false)
    expect(calls).toEqual([])
  })

  it('a key the line leaves out is null now; a line archived leaves my list; neither reads', async () => {
    rowsByKey.set('rpc:my_list', [listRow('g-1', 1, 4, { chat: { ...chatRow('g-1', 'group'), avatar_url: '/a.png' } }), listRow('t-1', 1, 4), listRow('d-1', 1, null)])
    const projection = await started()
    expect(row(projection.current(), 'g-1')).toMatchObject({ avatar: '/a.png' })
    let rows = await projection.applyChannel(headRow({ head_seq: 5, line: sharedOf(listRow('g-1', 1, 5)) }), '5', signal())
    expect(row(rows, 'g-1').avatar).toBeNull()
    rows = await projection.applyChannel(headRow({ head_seq: 6, line: { ...sharedOf(listRow('g-1', 1, 6)), status: 'archived' } }), '5', signal())
    expect(rows!.some(item => item.id === 'g-1')).toBe(false)
    expect(readArchivedGroups().has('g-1')).toBe(true) // #2548: said for whoever lists it from another source
    expect(calls).toEqual([])
  })

  it('everyone\'s newest message is not the one my line shows (I hid it): my line is read (§6)', async () => {
    const projection = await started()
    const line = sharedOf(listRow('g-1', 2, 5, { preview: preview('g-1', 2, 'hidden from me') }))
    await projection.applyChannel(headRow({ head_seq: 5, line }), '5', signal())
    expect(lineReads()).toEqual([['g-1']])
  })

  it('R2 a topic\'s seats changed: its roster, when held, is read; its line is not', async () => {
    const projection = await started()
    await projection.applyChannel([{ kind: 'roster', chat_id: 't-1', v: 1 }], '5', signal())
    calls.length = 0
    const topic = sharedOf(listRow('t-1', 1, 5))
    await projection.applyChannel(headRow({ topic_id: 't-1', head_seq: 5, line: topic }), '5', signal())
    expect(calls.map(call => call.key)).toEqual(['rpc:list_rosters'])
  })

  it('a topic\'s line on its group\'s head is that topic\'s row for the group\'s topic list (@@@topic-lines)', async () => {
    const projection = await started()
    const deliver = new Map<string, (payload: unknown) => void>()
    const detach = projection.attach({ subscribe: () => () => undefined, cursor: () => '5', signal, publish: async () => undefined,
      topics: { subscribe: (topic: string, event: string, onEvent: (payload: unknown) => void) => { deliver.set(`${topic}#${event}`, onEvent); return `${topic}#${event}` },
        unsubscribe: () => undefined } } as never)
    const said: unknown[] = []
    const stop = subscribeTopicLineChanges((_viewer, groupId, change) => { said.push([groupId, change]) })
    try {
      deliver.get('chat:g-1:head#row')!({ chat_id: 'g-1', topic_id: 't-1', head_seq: 5, line: { ...sharedOf(listRow('t-1', 1, 5)), name: 'Topic renamed' } })
      await vi.waitFor(() => expect(said).toContainEqual(['g-1', { kind: 'row', topicId: 't-1' }]))
    } finally { stop(); detach() }
  })

  it('R5–R7 my channel\'s row is my row: written with no read', async () => {
    const projection = await started()
    const carried = myRow(listRow('d-1', 3, null, { preview: preview('d-1', 2, 'before the recall') }), '1')
    const rows = await projection.applyChannel(readUserChannelEvent('row', { chat_id: 'd-1', seq: 3, list_v: '1', ...carried }, ME), '5', signal())
    expect(calls).toEqual([])
    expect(row(rows, 'd-1')).toMatchObject({ last_message_preview: 'before the recall', peer_user_id: PEER })
  })

  it('a row left out (read: true) is read; none and no read takes the row off my list with my seat, reading nothing', async () => {
    const projection = await started()
    rowsByKey.set('rpc:my_list', [listRow('d-1', 1, null, { membership: { ...seat('d-1', ME), list_v: '1' }, preview: preview('d-1', 1, 'read again') })])
    let rows = await projection.applyChannel(readUserChannelEvent('row', { chat_id: 'd-1', list_v: '1', read: true }, ME), '5', signal())
    expect(lineReads()).toEqual([['d-1']])
    expect(row(rows, 'd-1')).toMatchObject({ last_message_preview: 'read again' })
    calls.length = 0
    rows = await projection.applyChannel(readUserChannelEvent('row', { chat_id: 'd-1', list_v: '2' }, ME), '5', signal())
    expect(rows!.some(item => item.id === 'd-1')).toBe(false)
    expect(projection.isMembershipRevoked('d-1')).toBe(true)
    expect(calls).toEqual([])
  })

  it('list joined carries the new row: it is on my list with no my_list read (the group\'s roster is read beside it)', async () => {
    const projection = await started()
    rowsByKey.set('active_members', [...rowsByKey.get('active_members')!, seat('g-2', ME)])
    const carried = myRow(listRow('g-2', 1, 1, { preview: preview('g-2', 1, 'welcome') }), '1')
    const rows = await projection.applyChannel(readUserChannelEvent('list', { chat_id: 'g-2', kind: 'joined', list_v: '1', ...carried }, ME), '5', signal())
    expect(lineReads()).toEqual([])
    expect(row(rows, 'g-2')).toMatchObject({ last_message_preview: 'welcome' })
  })

  it('an event at or below my seat\'s list version is old; a read at that version wins the tie', async () => {
    const projection = await started()
    await projection.applyChannel([{ kind: 'seat', chat_id: 'g-1', list_v: '2', settings_version: 1, is_pinned: true }], '5', signal())
    const older = myRow(listRow('g-1', 1, 4, { preview: preview('g-1', 1, 'older row') }), '2')
    expect(await projection.applyChannel(readUserChannelEvent('row', { chat_id: 'g-1', list_v: '2', ...older }, ME), '5', signal())).toBeNull()
    expect(row(projection.current(), 'g-1')).toMatchObject({ is_pinned: true, last_message_preview: 'old' })
    rowsByKey.set('rpc:my_list', [listRow('g-1', 1, 4, { membership: { ...seat('g-1', ME), is_pinned: true, list_v: '2' }, preview: preview('g-1', 1, 'the read') })])
    const rows = await projection.applyChannel([{ kind: 'reread', chat_ids: ['g-1'] }], '5', signal())
    expect(row(rows, 'g-1')).toMatchObject({ is_pinned: true, last_message_preview: 'the read' })
  })

  it('a row read behind the line the head applied is not taken, its conversation with it', async () => {
    const projection = await started()
    await projection.applyChannel(headRow({ head_seq: 5, line: { ...sharedOf(listRow('g-1', 1, 5)), name: 'Renamed' } }), '5', signal())
    rowsByKey.set('rpc:my_list', [listRow('g-1', 1, 4)]) // read before the rename: head_seq 4, the old name
    const rows = await projection.applyChannel([{ kind: 'reread', chat_ids: ['g-1'] }], '5', signal())
    expect(row(rows ?? projection.current(), 'g-1')).toMatchObject({ name: 'Renamed' })
  })

  it('a conversation and my seat read again at the same cursor take the newer read', async () => {
    const projection = await started()
    rowsByKey.set('rpc:my_list', [listRow('g-1', 1, 4, { chat: { ...chatRow('g-1', 'group'), name: 'Read again' },
      membership: { ...seat('g-1', ME, 3), version: 2, list_v: '1' } })])
    const rows = await projection.applyChannel([{ kind: 'reread', chat_ids: ['g-1'] }], '5', signal())
    expect(row(rows, 'g-1')).toMatchObject({ name: 'Read again', last_read_seq: 3 })
  })

  it('a read in flight when my row left the list does not bring it back', async () => {
    const projection = await started()
    slow.wholeMs = 20
    const whole = projection.readWhole('5', signal(), true) // out now: it lists g-1 at list version 0
    await sleep(5)
    const gone = projection.applyChannel([{ kind: 'gone', chat_id: 'g-1', archived: false, seat: 'gone', list_v: '1' }], '5', signal())
    await Promise.all([whole, gone])
    expect(projection.current().some(item => item.id === 'g-1')).toBe(false)
    expect(projection.isMembershipRevoked('g-1')).toBe(true)
  })

  it('a row joined while a whole read that does not list it is in flight stays on my list', async () => {
    const projection = await started()
    slow.wholeMs = 20
    const whole = projection.readWhole('5', signal(), true) // out now: g-2 is not mine yet
    await sleep(5)
    rowsByKey.set('active_members', [...rowsByKey.get('active_members')!, seat('g-2', ME)])
    const carried = myRow(listRow('g-2', 1, 1, { preview: preview('g-2', 1, 'welcome') }), '1')
    const joined = projection.applyChannel(readUserChannelEvent('list', { chat_id: 'g-2', kind: 'joined', list_v: '1', ...carried }, ME), '5', signal())
    await Promise.all([whole, joined])
    expect(row(projection.current(), 'g-2')).toMatchObject({ last_message_preview: 'welcome' })
    expect(projection.isMembershipRevoked('g-2')).toBe(false)
  })

  it('a payload outside the v3 contract fails loudly', () => {
    expect(() => readUserChannelEvent('self', { chat_id: 'd-1', kind: 'read', value: 7, version: 2 }, ME)).toThrow('list_v')
    expect(() => readUserChannelEvent('list', { chat_id: 'g-2', kind: 'joined', list_v: '1' }, ME)).toThrow('neither a row nor read')
    expect(() => readUserChannelEvent('row', { chat_id: 'd-1', list_v: '1', row: { id: 'd-2', list_v: '1' } }, ME)).toThrow('another conversation')
    expect(() => readUserChannelEvent('row', { chat_id: 'd-1', list_v: '2', row: { id: 'd-1', list_v: '1' } }, ME)).toThrow('another list_v')
    expect(() => headRow({ head_seq: 5, seq: 3, line: { id: 'g-1' } })).toThrow('with seq or read')
    expect(() => headRow({ head_seq: 5, line: { id: 'g-2' } })).toThrow('another conversation')
  })
})

describe('what a channel event announces', () => {
  const preview = { id: 'm-3', chat_id: 't-1', seq: 3, created_at: '2026-11-29T10:00:00Z', content_type: 'attachment', preview: 'vote.guguext',
    sender_user_id: 'peer', client_message_id: null, send_group_size: 2 }
  it('a group head says whether it calls me; a call always does and carries its thread and send group; a direct head does not', async () => {
    const { readMessageArrival } = await import('../../../../apps/desktop/src/lib/listChannels')
    const head = { chat_id: 'g-1', topic_id: 't-1', head_seq: 9, seq: 3, message_id: 'm-3', sender_user_id: 'peer', created_at: 'x', preview }
    expect(readMessageArrival('head', 'head', { ...head, calls: ['*'] }, ME)).toEqual({ id: 'm-3', chat_id: 't-1', seq: 3, sender_user_id: 'peer',
      created_at: '2026-11-29T10:00:00Z', content_type: 'attachment', client_message_id: null, preview: 'vote.guguext', send_group_id: null,
      send_group_size: 2, calls: true })
    expect(readMessageArrival('head', 'head', { ...head, calls: ['other'] }, ME)).toMatchObject({ calls: false })
    expect(readMessageArrival('head', 'head', { ...head, calls: [ME], preview: { ...preview, send_group_id: 'sg' } }, ME)).toMatchObject({ send_group_id: 'sg' })
    expect(readMessageArrival('head', 'row', { chat_id: 'g-1', head_seq: 10 }, ME)).toBeNull()
    const call = { chat_id: 'g-1', ev: 4, reason: 'named', row: { id: 'm-3', seq: 3, thread_root_id: 'root', send_group_id: 'sg' }, preview }
    expect(readMessageArrival('user', 'call', call, ME)).toMatchObject({ calls: true, send_group_id: 'sg' })
    expect(readMessageArrival('user', 'head', { chat_id: 'd-1', seq: 3, message_id: 'm-3', sender_user_id: ME, created_at: 'x', preview }, ME))
      .toMatchObject({ calls: false })
    expect(readMessageArrival('user', 'sent', { chat_id: 'd-1', seq: 3, message_id: 'm-3', agent_sender: { name: 'a' }, preview }, ME)).toBeNull()
    expect(() => readMessageArrival('user', 'call', { ...call, preview: {} }, ME)).toThrow('requires')
  })
})

// @@@list-read-clock: a failed list read waits on its key's clock (SPEC §2.3); pushes do not read it again, other keys
// are read as usual, and a channel of the list standing again reads it at once.
describe('the list read clock', () => {
  beforeEach(() => { resetConnectionOwner(); vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  const attach = (projection: ReturnType<typeof createChatProjection>) => projection.attach({
    subscribe: () => () => undefined, cursor: () => '5', signal, publish: async () => undefined,
    topics: { subscribe: (topic: string, event: string) => `${topic}#${event}`, unsubscribe: () => undefined },
  } as never)

  it('a failed key is left out of the next waves until its clock runs; another key is read meanwhile', async () => {
    const projection = await started()
    const detach = attach(projection)
    await vi.advanceTimersByTimeAsync(0) // the whole read on attach (@@@back-read) answers
    failing.add('d-1')
    await expect(projection.applyChannel([{ kind: 'reread', chat_ids: ['d-1'] }], '5', signal())).rejects.toThrow('read failed')
    failing.clear()
    calls.length = 0
    await projection.applyChannel([{ kind: 'reread', chat_ids: ['d-1', 'g-1'] }], '5', signal())
    expect(lineReads()).toEqual([['g-1']]) // the push named d-1: it stays on its clock
    calls.length = 0
    await vi.advanceTimersByTimeAsync(1_000)
    expect(lineReads()).toEqual([['d-1']]) // the clock read it
    detach()
  })

  it('a channel of the list standing again reads a waiting key at once, and clears its clock', async () => {
    const projection = await started()
    const detach = attach(projection)
    await vi.advanceTimersByTimeAsync(0) // the whole read on attach (@@@back-read) answers
    failing.add('d-1')
    await expect(projection.applyChannel([{ kind: 'reread', chat_ids: ['d-1'] }], '5', signal())).rejects.toThrow('read failed')
    failing.clear()
    calls.length = 0
    noteChannel('user:u-me', 'stood')
    await vi.advanceTimersByTimeAsync(0)
    expect(lineReads()).toEqual([['d-1']])
    calls.length = 0
    await vi.advanceTimersByTimeAsync(30_000)
    expect(lineReads()).toEqual([]) // no clock left
    detach()
  })
})

// @@@back-read — what the rows are now comes from reading my whole list: at once on coming back (beside the reconnect,
// not behind the joins), and once when a wave of joins is answered (what came between that read and the joins standing).
// A channel standing reads nothing. Accounts here are 300+ conversations (§12 A: the last refactor was accepted on small
// accounts).
describe('the whole list read on coming back and after each wave', () => {
  beforeEach(() => { resetConnectionOwner() })
  const GROUPS = Array.from({ length: 320 }, (_, index) => `g-${String(index + 1).padStart(3, '0')}`)
  const wholeReads = () => calls.filter(call => call.key === 'rpc:my_list' && !call.ids).length
  const idReads = () => calls.filter(call => call.key === 'rpc:my_list' && call.ids).map(call => [...call.ids!].sort())
  const settle = async () => { for (let tick = 0; tick < 8; tick += 1) await new Promise(resolve => setTimeout(resolve, 0)) }
  const bigAccount = (line: (id: string) => Record<string, unknown> = id => listRow(id, 1, 1)) => {
    rowsByKey.set('active_members', [...GROUPS.map(id => seat(id, ME)), seat('d-1', ME), seat('d-1', PEER)])
    rowsByKey.set('chats', [...GROUPS.map(id => chatRow(id, 'group')), chatRow('d-1', 'dm')])
    rowsByKey.set('rpc:my_list', [...GROUPS.map(line), listRow('d-1', 1, null)])
  }
  const serverRow = (id: string, fields: Record<string, unknown>) => {
    rowsByKey.set('rpc:my_list', rowsByKey.get('rpc:my_list')!.map(item => (item.chat as { id: string }).id === id ? { ...item, ...fields } : item))
  }
  const attachTo = (projection: ReturnType<typeof createChatProjection>) => {
    // One event of my channel has two listeners (the list, and my copies into the message store): a push reaches both.
    const deliver = new Map<string, (payload: unknown) => void>()
    const detach = projection.attach({
      subscribe: () => () => undefined, cursor: () => '5', signal,
      publish: async () => undefined,
      topics: { subscribe: (topic: string, event: string, onEvent: (payload: unknown) => void) => { const before = deliver.get(`${topic}#${event}`); deliver.set(`${topic}#${event}`, (payload) => { before?.(payload); onEvent(payload) }); return `${topic}#${event}` }, unsubscribe: () => undefined },
    } as never)
    const joinAll = () => {
      const topics = [...new Set([...deliver.keys()].map(key => key.split('#')[0]!))]
      for (const topic of topics) noteJoining(topic)
      noteSocket('open')
      for (const topic of topics) noteChannel(topic, 'stood')
    }
    return { deliver, rowOf: (id: string) => projection.current().find(item => item.id === id)!, joinAll, detach }
  }

  it('a wave of joins answered reads my whole list once: one call for 321 conversations, no read per channel', async () => {
    bigAccount()
    const projection = await started()
    const { joinAll, detach } = attachTo(projection)
    await settle()
    calls.length = 0
    joinAll()
    await settle()
    expect(wholeReads()).toBe(1)
    expect(idReads()).toEqual([])
    detach()
  })

  it('a conversation opened on a socket that stands is a wave with no list in it: no list read', async () => {
    bigAccount()
    const projection = await started()
    const { joinAll, detach } = attachTo(projection)
    await settle()
    joinAll()
    await settle()
    calls.length = 0
    noteJoining('chat:d-1') // the registry joins the open conversation's channel
    noteChannel('chat:d-1', 'stood')
    await settle()
    expect(calls.filter(call => call.key === 'rpc:my_list')).toEqual([])
    detach()
  })

  // @@@two-reads-new-group: the row appears by its own read; what came before its head stood comes by the wave's read.
  it('a group new to my list: one read by id, then one whole read when its join is answered, which brings a message sent before it', async () => {
    bigAccount()
    const projection = await started()
    const { deliver, rowOf, joinAll, detach } = attachTo(projection)
    await settle()
    joinAll()
    await settle()
    calls.length = 0
    rowsByKey.set('active_members', [...rowsByKey.get('active_members')!, seat('g-new', ME)])
    rowsByKey.set('chats', [...rowsByKey.get('chats')!, chatRow('g-new', 'group')])
    rowsByKey.set('rpc:my_list', [...rowsByKey.get('rpc:my_list')!, listRow('g-new', 1, 1)])
    deliver.get('user:u-me#list')!({ chat_id: 'g-new', kind: 'joined' })
    await settle()
    expect(rowOf('g-new').last_message_preview).toBe('old')
    expect(deliver.has('chat:g-new:head#head')).toBe(true)
    expect(idReads()).toEqual([['g-new']])
    expect(wholeReads()).toBe(0)
    serverRow('g-new', { latest_seq: 2, head_seq: 2, preview: preview('g-new', 2, 'before the join'), first_unread: { message_id: 'g-new-m2', seq: 2 } })
    noteJoining('chat:g-new:head') // the registry joins its head on the socket that stands
    noteChannel('chat:g-new:head', 'stood')
    await settle()
    expect(wholeReads()).toBe(1)
    expect(idReads()).toEqual([['g-new']])
    expect(rowOf('g-new')).toMatchObject({ last_message_preview: 'before the join', first_unread: { message_id: 'g-new-m2', seq: 2 } })
    detach()
  })

  it('coming back reads the whole list at once, before any join; the same return said twice reads once; offline reads nothing', async () => {
    bigAccount()
    const projection = await started()
    const { detach } = attachTo(projection)
    await settle()
    calls.length = 0
    noteReturn()
    noteForeground('resume') // one return, said by the window and by the platform
    await settle()
    expect(wholeReads()).toBe(1)
    noteSocket('close')
    noteRequest('failed') // the link is down
    noteReturn()
    await settle()
    expect(wholeReads()).toBe(1)
    detach()
  })

  // @@@catch-up-once: the account log takes its cursor from the read of the same return, whoever asks first.
  it.each(['the log asks first', 'the list asks first'])('%s: one return on a standing socket is one whole read and one roster read, whose revision the log gets', async (order) => {
    bigAccount()
    const projection = await started()
    const { joinAll, rowOf, detach } = attachTo(projection)
    await settle()
    joinAll()
    await settle()
    calls.length = 0
    serverRow('g-007', { latest_seq: 2, head_seq: 2, preview: preview('g-007', 2, 'while away') })
    const asked = order === 'the log asks first' ? projection.readWhole('5', signal(), true) : null
    noteReturn()
    const revision = asked ?? projection.readWhole('5', signal(), true)
    noteForeground('resume')
    expect(await revision).toBe('0')
    expect(rowOf('g-007').last_message_preview, 'its rows are in place when it answers').toBe('while away')
    await settle()
    expect(wholeReads()).toBe(1)
    expect(calls.filter(call => call.key === 'rpc:list_rosters')).toHaveLength(1)
    detach()
  })

  it('a connection really lost: at most two whole reads and two roster reads, one on coming back and one after the joins', async () => {
    bigAccount()
    const projection = await started()
    const { joinAll, detach } = attachTo(projection)
    await settle()
    joinAll()
    await settle()
    calls.length = 0
    noteSocket('close')
    noteRequest('failed') // the link is down
    noteRequest('answered') // back, over a request; the socket follows
    await Promise.all([projection.readWhole('5', signal(), true), settle()])
    expect(wholeReads()).toBe(1)
    joinAll()
    await settle()
    expect(wholeReads()).toBe(2)
    expect(calls.filter(call => call.key === 'rpc:list_rosters')).toHaveLength(2)
    detach()
  })

  it('the log waits through a failed whole read and gets the one the list\'s clock makes: no read of its own', async () => {
    bigAccount()
    const projection = await started()
    const { detach } = attachTo(projection)
    await settle()
    calls.length = 0
    failing.add('*')
    noteReturn()
    const answered = vi.fn()
    const revision = projection.readWhole('5', signal(), true).then(answered)
    await settle()
    expect([wholeReads(), answered.mock.calls.length]).toEqual([1, 0])
    failing.clear()
    await new Promise(resolve => setTimeout(resolve, 1_100)) // the clock's first step
    await revision
    expect(answered).toHaveBeenCalledExactlyOnceWith('0')
    expect(wholeReads()).toBe(2)
    const stopped = new AbortController()
    failing.add('*')
    const abandoned = projection.readWhole('5', stopped.signal, true)
    stopped.abort(new Error('signed out'))
    await expect(abandoned).rejects.toThrow('signed out')
    detach()
  })

  // A whole read wanted while one is in flight is its own read: the one in flight was sent before what it is for.
  it('a message sent after the read on the socket standing went out and before the joins stood is in its row after the wave', async () => {
    bigAccount()
    const projection = await started()
    const { deliver, rowOf, joinAll, detach } = attachTo(projection)
    await settle()
    joinAll()
    await settle()
    const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
    const topics = [...new Set([...deliver.keys()].map(key => key.split('#')[0]!))]
    slow.wholeMs = 15
    noteSocket('close')
    await sleep(10)
    for (const topic of topics) noteJoining(topic)
    noteSocket('open') // back: the whole read goes out
    await sleep(2)
    serverRow('g-007', { latest_seq: 2, head_seq: 2, preview: preview('g-007', 2, 'between'), first_unread: { message_id: 'g-007-m2', seq: 2 } })
    await sleep(3)
    for (const topic of topics) noteChannel(topic, 'stood') // the wave, while the back read is in flight
    await sleep(60)
    await settle()
    expect(rowOf('g-007')).toMatchObject({ last_message_preview: 'between', first_unread: { message_id: 'g-007-m2', seq: 2 } })
    detach()
  })

  // @@@up-is-back costs a [back] whole read beside the [wave] one. On a flapping link (Cell 3 g: three cuts in 9 s) the
  // scheduler holds them to one in flight and one queued: at most two whole reads per settled reconnect. Time is 1/100:
  // a whole read answers in 1.5 s, the socket stands again 1 s after a cut, cuts are 3 s apart.
  it('a flapping link: three cuts in 9 s send at most two whole reads per reconnect, never two at once', async () => {
    bigAccount()
    const projection = await started()
    const { deliver, joinAll, detach } = attachTo(projection)
    await settle()
    joinAll()
    await settle()
    const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
    const topics = [...new Set([...deliver.keys()].map(key => key.split('#')[0]!))]
    let backs = 0
    const stopBack = onBack(() => { backs += 1 })
    slow.wholeMs = 15
    calls.length = 0
    // A cut; the socket stands again 1 s later ([back]); its joins are answered 0.5 s after that ([wave]).
    const reconnect = async () => {
      noteSocket('close')
      await sleep(10)
      for (const topic of topics) noteJoining(topic)
      noteSocket('open')
      await sleep(5)
      for (const topic of topics) noteChannel(topic, 'stood')
    }
    await reconnect()
    await sleep(60)
    await settle()
    const single = wholeReads()
    calls.length = 0
    for (let cut = 0; cut < 3; cut += 1) { await reconnect(); await sleep(20) }
    await sleep(60)
    await settle()
    console.info(`[flap] one reconnect: ${single} whole reads; three cuts in 9 s: ${wholeReads()} whole reads, ${backs} backs, at most ${slow.maxInFlight} in flight`)
    stopBack()
    expect(single).toBe(2)
    expect(wholeReads()).toBeLessThanOrEqual(2 * 3)
    expect(slow.maxInFlight).toBe(1)
    detach()
  })

  // §12 D-10: a message sent to a quiet group after the list read went out and before the joins stood comes on no channel.
  it('a message between the read on coming back and the joins standing, in a group that stays quiet, is in its row after the wave', async () => {
    bigAccount()
    const projection = await started()
    const { rowOf, joinAll, detach } = attachTo(projection)
    await settle()
    noteReturn()
    await settle()
    expect(rowOf('g-007').last_message_preview).toBe('old')
    serverRow('g-007', { latest_seq: 2, head_seq: 2, preview: preview('g-007', 2, 'between'), first_unread: { message_id: 'g-007-m2', seq: 2 } })
    joinAll()
    await settle()
    expect(rowOf('g-007')).toMatchObject({ last_message_preview: 'between', first_unread: { message_id: 'g-007-m2', seq: 2 } })
    detach()
  })

  it('a head that came after the read went out is not taken back by its answer', async () => {
    bigAccount()
    const projection = await started()
    const { rowOf, detach } = attachTo(projection)
    await settle()
    noteReturn() // the read goes out; the server answers with the row as of head 1
    const head = projection.applyChannel([{ kind: 'head_gap', group_id: 'g-001', head_seq: 2 },
      { kind: 'news', chat_id: 'g-001', order: 2, seq: 2, message_id: 'g-001-m2', mine: false, calls_me: false, preview: preview('g-001', 2, 'live') }], '5', signal())
    await settle()
    await head
    expect(rowOf('g-001').last_message_preview).toBe('live')
    detach()
  })

  // §12 D-11 and the seat rule: each half of my seat is as of its own version.
  it('read on another device while I was away: coming back clears the row\'s unread and keeps its preview', async () => {
    bigAccount(id => listRow(id, 2, 2, { preview: preview(id, 2, 'p2'), first_unread: { message_id: `${id}-m2`, seq: 2 } }))
    const projection = await started()
    const { rowOf, detach } = attachTo(projection)
    await settle()
    expect(rowOf('g-010').first_unread).toEqual({ message_id: 'g-010-m2', seq: 2 })
    serverRow('g-010', { membership: { ...seat('g-010', ME, 2), version: 2 }, first_unread: null })
    noteReturn()
    await settle()
    expect(rowOf('g-010')).toMatchObject({ first_unread: null, calls: 0, last_read_seq: 2, last_message_preview: 'p2' })
    detach()
  })

  it('my read held, a read answered with my seat before it does not bring the unread back', async () => {
    bigAccount(id => listRow(id, 2, 2, { preview: preview(id, 2, 'p2'), first_unread: { message_id: `${id}-m2`, seq: 2 } }))
    const projection = await started()
    const { rowOf, detach } = attachTo(projection)
    await settle()
    await projection.applyChannel([{ kind: 'read', chat_id: 'g-010', last_read_seq: 2, version: 2, list_v: '1' }], '5', signal())
    expect(rowOf('g-010').first_unread).toBeNull()
    noteReturn() // the server has not committed my read yet: list version 0, g-010 unread (@@@list-v: old as a whole)
    await settle()
    expect(rowOf('g-010')).toMatchObject({ first_unread: null, last_read_seq: 2 })
    detach()
  })

  // §12 G-18: a list read twice delivers the same message again; what is announced comes from the channel, once.
  it('one message reaching by the read on coming back, its head, and the read after the wave is announced once', async () => {
    bigAccount()
    const projection = await started()
    const { deliver, rowOf, joinAll, detach } = attachTo(projection)
    await settle()
    const announced: string[] = []
    const stop = subscribeMessageArrivals((_account, arrivals) => announced.push(...arrivals.map(arrival => arrival.id)))
    serverRow('g-002', { latest_seq: 2, head_seq: 2, preview: preview('g-002', 2, 'once'), first_unread: { message_id: 'g-002-m2', seq: 2 } })
    noteReturn()
    await settle()
    deliver.get('chat:g-002:head#head')!({ chat_id: 'g-002', head_seq: 2, seq: 2, message_id: 'g-002-m2', sender_user_id: PEER, created_at: '2026-11-02T00:00:00Z', preview: preview('g-002', 2, 'once'), calls: [] })
    await settle()
    joinAll()
    await settle()
    expect(announced).toEqual(['g-002-m2'])
    expect(rowOf('g-002')).toMatchObject({ last_message_preview: 'once', first_unread: { message_id: 'g-002-m2', seq: 2 }, calls: 0 })
    stop()
    detach()
  })

  // @@@announced-mark — only a push announces, once per message; one banner per send.
  it('announces a pushed message once, by whichever channel comes first; a read announces nothing', async () => {
    bigAccount(id => id === 'g-003' ? listRow(id, 4, 4, { first_unread: { message_id: 'g-003-m2', seq: 2 } }) : listRow(id, 1, 1))
    const projection = await started()
    const { deliver, joinAll, detach } = attachTo(projection)
    const announced: Array<{ id: string; sameSend: boolean }> = []
    const stop = subscribeMessageArrivals((_account, arrivals) => announced.push(...arrivals.map(({ id, sameSend }) => ({ id, sameSend }))))
    await settle()
    joinAll()
    await settle()
    expect(announced).toEqual([]) // the cold start's backlog (g-003, 3 unread) came by reads
    const head = (seq: number, extra: Record<string, unknown> = {}) => ({ chat_id: 'g-001', head_seq: seq, seq, message_id: `g-001-m${seq}`,
      sender_user_id: PEER, created_at: 'x', preview: { ...preview('g-001', seq, 'hi'), ...extra }, calls: [ME] })
    const call = (seq: number) => ({ chat_id: 'g-001', ev: seq, reason: 'named', row: { id: `g-001-m${seq}`, seq }, preview: preview('g-001', seq, 'hi') })
    deliver.get('user:u-me#call')!(call(2))
    deliver.get('chat:g-001:head#head')!(head(2))
    deliver.get('chat:g-001:head#head')!(head(2)) // pushed again after a rejoin
    await settle()
    expect(announced).toEqual([{ id: 'g-001-m2', sameSend: false }])
    // Five files in one send: each is announced (an App package among them still counts), one banner.
    for (let seq = 3; seq <= 7; seq += 1) deliver.get('chat:g-001:head#head')!(head(seq, { send_group_id: 'send-1', send_group_size: 5 }))
    await settle()
    expect(announced.slice(1)).toEqual([3, 4, 5, 6, 7].map(seq => ({ id: `g-001-m${seq}`, sameSend: seq > 3 })))
    stop()
    detach()
  })

  // A group's messages come on its head; a whisper to me only on my channel (`call`: a message with no head). Two
  // channels keep no order between them.
  it('a whisper that arrives after a later message of the group is announced too, each once', async () => {
    bigAccount()
    const projection = await started()
    const { deliver, joinAll, detach } = attachTo(projection)
    const announced: string[] = []
    const stop = subscribeMessageArrivals((_account, arrivals) => announced.push(...arrivals.map(arrival => arrival.id)))
    await settle()
    joinAll()
    await settle()
    const later = { chat_id: 'g-001', head_seq: 3, seq: 3, message_id: 'g-001-m3', sender_user_id: PEER, created_at: 'x', preview: preview('g-001', 3, 'to all'), calls: [] }
    const whisper = { chat_id: 'g-001', ev: 2, reason: 'named', row: { id: 'g-001-m2', chat_id: 'g-001', seq: 2, ev: 2, sender_user_id: PEER, is_whisper: true, content: 'to you', content_type: 'text', created_at: 'x' }, preview: preview('g-001', 2, 'to you') }
    deliver.get('chat:g-001:head#head')!(later)
    deliver.get('user:u-me#call')!(whisper)
    deliver.get('user:u-me#call')!(whisper) // pushed again after a rejoin
    deliver.get('chat:g-001:head#head')!(later)
    await settle()
    expect(announced).toEqual(['g-001-m3', 'g-001-m2'])
    stop()
    detach()
  })

  it('two sends of several files that arrive interleaved: one banner per send', async () => {
    bigAccount()
    const projection = await started()
    const { deliver, joinAll, detach } = attachTo(projection)
    const banners: string[] = []
    const stop = subscribeMessageArrivals((_account, arrivals) => banners.push(...arrivals.filter(arrival => !arrival.sameSend).map(arrival => arrival.id)))
    await settle()
    joinAll()
    await settle()
    for (const [seq, send_group_id] of [[2, 'send-a'], [3, 'send-b'], [4, 'send-a'], [5, 'send-b']] as const) {
      deliver.get('chat:g-001:head#head')!({ chat_id: 'g-001', head_seq: seq, seq, message_id: `g-001-m${seq}`, sender_user_id: PEER, created_at: 'x', calls: [],
        preview: { ...preview('g-001', seq, 'file'), send_group_id } })
    }
    await settle()
    expect(banners).toEqual(['g-001-m2', 'g-001-m3'])
    stop()
    detach()
  })

  // @@@announced-mark lives with one attachment: a new sign-in starts with none; a conversation that leaves my list and
  // comes back keeps its mark, which only holds back messages already announced.
  it('the mark is the attachment\'s: a conversation back on my list announces its next push; a new attachment starts empty', async () => {
    bigAccount()
    const dmHead = (seq: number) => ({ chat_id: 'd-1', seq, message_id: `d-1-m${seq}`, sender_user_id: PEER, created_at: 'x', preview: preview('d-1', seq, 'hi') })
    const announced: string[] = []
    const stop = subscribeMessageArrivals((_account, arrivals) => announced.push(...arrivals.map(arrival => arrival.id)))
    const first = attachTo(await started())
    await settle()
    first.deliver.get('user:u-me#head')!(dmHead(2))
    await settle()
    first.deliver.get('user:u-me#list')!({ chat_id: 'd-1', kind: 'left' })
    await settle()
    first.deliver.get('user:u-me#list')!({ chat_id: 'd-1', kind: 'joined' })
    await settle()
    first.deliver.get('user:u-me#head')!(dmHead(3))
    await settle()
    expect(announced).toEqual(['d-1-m2', 'd-1-m3'])
    first.detach()
    const second = attachTo(await started())
    await settle()
    second.deliver.get('user:u-me#head')!(dmHead(3))
    await settle()
    expect(announced).toEqual(['d-1-m2', 'd-1-m3', 'd-1-m3'])
    stop()
    second.detach()
  })

  // @@@refused-event
  it('an event outside the contract is read again, not dropped: what it names, or the whole list when it names nothing', async () => {
    bigAccount()
    const projection = await started()
    const { deliver, joinAll, detach } = attachTo(projection)
    await settle()
    joinAll()
    await settle()
    calls.length = 0
    deliver.get('chat:g-005:head#head')!({ chat_id: 'g-005', head_seq: 3, seq: 3, message_id: 'm', preview: {} }) // no calls
    await settle()
    expect(idReads()).toEqual([['g-005']])
    expect(calls.filter(call => call.key === 'rpc:list_rosters').map(call => call.ids)).toEqual([['g-005']])
    expect(wholeReads()).toBe(0)
    deliver.get('user:u-me#self')!({ kind: 'read', value: 4, version: 2 }) // no chat_id
    await settle()
    expect(wholeReads()).toBe(1)
    detach()
  })

  // §12 A-2 / H-20: a read that did not read the whole list says nothing about what is not in it.
  it('the read on coming back fails: its clock reads the whole list again, and what came while I was away is in its row', async () => {
    bigAccount()
    const projection = await started()
    const { rowOf, detach } = attachTo(projection)
    await settle()
    serverRow('g-007', { latest_seq: 2, head_seq: 2, preview: preview('g-007', 2, 'while away'), first_unread: { message_id: 'g-007-m2', seq: 2 } })
    failing.add('*')
    noteReturn()
    await settle()
    expect(rowOf('g-007').last_message_preview).toBe('old')
    failing.clear()
    await new Promise(resolve => setTimeout(resolve, 1_100)) // the clock's first step
    await settle()
    expect(rowOf('g-007')).toMatchObject({ last_message_preview: 'while away', first_unread: { message_id: 'g-007-m2', seq: 2 } })
    detach()
  })

  it('a whole read that fails or answers without a whole list removes no row, on coming back and after a wave', async () => {
    bigAccount()
    const projection = await started()
    const { joinAll, detach } = attachTo(projection)
    await settle()
    const before = projection.current().map(item => item.id).sort()
    bodiless.add('*')
    noteReturn()
    await settle()
    expect(projection.current().map(item => item.id).sort()).toEqual(before)
    bodiless.clear()
    failing.add('*')
    joinAll()
    await settle()
    expect(projection.current().map(item => item.id).sort()).toEqual(before)
    expect(before).toHaveLength(321)
    detach()
  })
})

// @@@roster-cell-port — the room surfaces take seats from these cells: a topic opened cold reads its roster once (its
// open's version and the surface asking are one key in one planner), and a seat added while it is open moves the cell,
// said once, with nothing else writing seats.
describe('room seats from the roster cell', () => {
  const rosterReads = (id: string) => calls.filter(call => call.key === 'rpc:list_rosters' && call.ids?.includes(id)).length
  const attachQuiet = (projection: ReturnType<typeof createChatProjection>) => projection.attach({
    subscribe: () => () => undefined, cursor: () => '5', signal, publish: async () => undefined,
    topics: { subscribe: (topic: string, event: string) => `${topic}#${event}`, unsubscribe: () => undefined },
  } as never)

  it('a topic opened cold: the open\'s roster version and the members page asking read the topic\'s roster once', async () => {
    const projection = await started()
    const detach = attachQuiet(projection)
    try {
      announceRoomChange(ME, 't-1', 'roster', 1)
      const cell = await rosterCell(ME, 't-1')
      await vi.waitFor(() => expect(rosterReads('t-1')).toBe(1))
      expect(cell?.seats.map(seat => seat.user_id)).toEqual([ME])
      // Held now: asked again, or its version said again, it reads nothing.
      announceRoomChange(ME, 't-1', 'roster', 1)
      await rosterCell(ME, 't-1')
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(rosterReads('t-1')).toBe(1)
    } finally { detach() }
  })

  it('a member added while the room is open: the cell moves on the roster version, said once, and the cell lists them', async () => {
    const projection = await started()
    const detach = attachQuiet(projection)
    const cells: string[][] = []
    const moves: string[] = []
    const stopCells = onRosterCells((_viewer, ids) => cells.push([...ids]))
    const stopMoves = subscribeRosterChanges((_viewer, changes) => moves.push(...changes.map(change => `${change.chatId}:${change.memberId}`)))
    try {
      expect((await rosterCell(ME, 'g-1'))?.seats.map(seat => seat.user_id)).toEqual([ME]) // held from the whole read
      expect(rosterReads('g-1')).toBe(0)
      rowsByKey.get('active_members')!.push(seat('g-1', PEER))
      announceRoomChange(ME, 'g-1', 'roster', 2)
      await vi.waitFor(() => expect(moves).toEqual([`g-1:${PEER}`]))
      expect(cells).toEqual([['g-1']])
      expect(rosterReads('g-1')).toBe(1)
      expect((await rosterCell(ME, 'g-1'))?.seats.map(seat => seat.user_id)).toEqual([ME, PEER])
      // The head's `roster` for the same version, arriving after: held, nothing read or said again.
      await projection.applyChannel([{ kind: 'roster', chat_id: 'g-1', v: 2 }], '5', signal())
      expect(rosterReads('g-1')).toBe(1)
      expect(moves).toEqual([`g-1:${PEER}`])
    } finally { stopCells(); stopMoves(); detach() }
  })

  it('a room I have no seat in answers null, not a read error', async () => {
    const projection = await started()
    const detach = attachQuiet(projection)
    try {
      expect(await rosterCell(ME, 'g-gone')).toBeNull()
    } finally { detach() }
  })
})
