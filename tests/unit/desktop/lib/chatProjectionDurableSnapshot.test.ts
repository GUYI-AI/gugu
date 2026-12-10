// @vitest-environment node
// @@@durable-snapshot — a warm start adopts the stored list at the committed cursor and reads nothing; afterwards only
// what the journal names is read, and a stored conversation the journal touches is read whole before it is re-assembled.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { identityFromRow, type DisplayIdentity } from '../../../../apps/desktop/src/lib/displayIdentity'
import { displayIdentity } from '../../../support/testHarness'
import { listRostersAnswer, myListAnswer } from '../../../support/myListAnswer'
import type { ChatItem } from '@gugu/core/shared/types/chat'

type Response = { data: unknown; error: { message: string } | null }
const calls: Array<{ key: string; columns?: string; ids?: readonly string[] }> = []
const rowsByKey = new Map<string, unknown[]>()
const errorsByKey = new Map<string, { message: string }>()
let delayedIdentities: Promise<DisplayIdentity[]> | null = null
function builder(key: string, args?: { p_chat_ids?: readonly string[] }): unknown {
  const call: { key: string; columns?: string; ids?: readonly string[] } = { key, ids: args?.p_chat_ids }
  const chain: unknown = new Proxy(function noop() {} as unknown as object, {
    get(_target, prop) {
      if (prop === 'select') return (columns: string) => { call.columns = columns; return chain }
      if (prop === 'in') return (_column: string, values: readonly string[]) => { call.ids = [...values]; return chain }
      if (prop === 'then') {
        return (onFulfilled: (value: Response) => unknown, onRejected?: (reason: unknown) => unknown) => {
          calls.push(call)
          const rows = (rowsByKey.get(key) ?? []) as Array<Record<string, unknown>>
          if (key === 'rpc:list_rosters') {
            const seats = (rowsByKey.get('active_members') ?? []) as Array<Record<string, unknown>>
            return servedPeople(listRostersAnswer(seats, call.ids, VIEWER, id => id.startsWith('g-'))).then(data => ({ data, error: null })).then(onFulfilled, onRejected)
          }
          if (key === 'rpc:my_list') {
            const error = errorsByKey.get(key) ?? null
            const data = error ? null : myListAnswer(rows as never, call.ids, (rowsByKey.get('active_members') ?? []) as Array<Record<string, unknown>>, VIEWER)
            return (data ? servedPeople(data) : Promise.resolve(data)).then(data => ({ data, error })).then(onFulfilled, onRejected)
          }
          const scoped = call.ids && key === 'chats' ? rows.filter(row => call.ids!.includes(String(row.id)))
            : call.ids && key === 'active_members' ? rows.filter(row => call.ids!.includes(String(row.chat_id)))
              : rows
          return Promise.resolve({ data: scoped, count: scoped.length, error: errorsByKey.get(key) ?? null }).then(onFulfilled, onRejected)
        }
      }
      return () => chain
    },
    apply: () => chain,
  })
  return chain
}
// A read's people are the server's identities, the same ones a by-id read answers, without their profile fields.
async function servedPeople<T extends { people: Array<{ id: string }> }>(data: T): Promise<T> {
  const served = await delayedIdentities
  return served ? { ...data, people: data.people.map(person => { const one = served.find(each => each.id === person.id); return one ? identityFromRow(one) : person }) } : data
}
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({
  chatDb: { from: (table: string) => builder(table), rpc: (fn: string, args: { p_chat_ids?: readonly string[] }) => builder(`rpc:${fn}`, args) },
  identityDb: { from: (table: string) => builder(table), rpc: (fn: string, args: { p_chat_ids?: readonly string[] }) => builder(`rpc:${fn}`, args) },
}))
vi.mock('../../../../apps/desktop/src/lib/identityReadAdapter', () => ({
  readDisplayIdentities: async (ids: readonly string[]) => {
    calls.push({ key: 'identity', ids })
    return delayedIdentities ?? ids.map((id) => displayIdentity(id, { display_name: `name-${id}`, type: 'human' }))
  },
}))
vi.mock('../../../../apps/desktop/src/lib/messageIngest', () => ({ ingestMessages: async () => undefined, initializeMessages: () => undefined, retireClosedMessageAccount: async () => undefined }))
const { createChatProjection } = await import('../../../../apps/desktop/src/lib/chatProjection')

const VIEWER = 'u-viewer'
const PEER = 'u-peer'
const seat = (chat_id: string, user_id: string) => ({
  chat_id, user_id, last_read_seq: 0, version: 1, notification_level: 'all', is_pinned: false,
  updated_at: '2026-10-29T00:00:00Z', joined_at: '2026-10-29T00:00:00Z', inbox_published_at: '2026-10-29T00:00:00Z',
})
const chatRow = (id: string, kind: 'group' | 'dm', at: string) => ({
  id, public_id: null, kind, status: 'active', name: kind === 'group' ? id : null, avatar_url: null, created_at: '2026-10-29T00:00:00Z',
  last_message_at: at, last_message_preview: null, next_message_seq: 1, pinned_message_id: null,
})
beforeEach(() => {
  calls.length = 0
  delayedIdentities = null
  rowsByKey.clear()
  errorsByKey.clear()
  rowsByKey.set('active_members', [seat('g-1', VIEWER), seat('g-2', VIEWER), seat('d-1', VIEWER), seat('d-1', PEER)])
  rowsByKey.set('chats', [chatRow('g-1', 'group', '2026-11-01T00:00:00Z'), chatRow('g-2', 'group', '2026-11-02T00:00:00Z'), chatRow('d-1', 'dm', '2026-11-03T00:00:00Z')])
  // The list's own line for each conversation: its last message is what orders the list.
  rowsByKey.set('rpc:my_list', ([['g-1', '2026-11-01T00:00:00Z'], ['g-2', '2026-11-02T00:00:00Z'], ['d-1', '2026-11-03T00:00:00Z']] as const).map(([id, at]) => ({
    chat: chatRow(id, id === 'd-1' ? 'dm' : 'group', at), membership: seat(id, VIEWER), latest_seq: 1, head_seq: id === 'd-1' ? null : 1, first_unread: null, calls: 0, first_call: null,
    preview: { chat_id: id, id: `${id}-m1`, created_at: at, preview: `last in ${id}`, seq: 1, content_type: 'text', sender_user_id: PEER, client_message_id: `${id}-m1` },
  })))
})
const wholeReads = () => calls.filter(call => call.key === 'rpc:my_list' && !call.ids).length
const signal = () => new AbortController().signal

/** What the previous run left in the repository: its published rows and their people. */
async function storedList(): Promise<{ rows: ChatItem[]; identities: ReturnType<ReturnType<typeof createChatProjection>['identities']> }> {
  const previous = createChatProjection(VIEWER)
  const rows = await previous.hydrate('5', signal())
  calls.length = 0
  return { rows, identities: previous.identities() }
}

it('stores each room roster beside the list: written when it changes, dropped with its row (@@@roster-cell)', async () => {
  const { createMemoryLocalSyncDb } = await import('../../../../apps/desktop/src/lib/localSyncDb')
  const { openImRepository, imSelectors, replaceChatRowsAndIdentities } = await import('../../../../apps/desktop/src/lib/imRepository')
  const projection = createChatProjection(VIEWER)
  const rows = await projection.hydrate('5', signal())
  const repository = await openImRepository(VIEWER, { adapter: createMemoryLocalSyncDb(), initialize: async () => {} })
  await replaceChatRowsAndIdentities(repository, rows, projection.identities(), undefined, projection.rosters)
  expect(imSelectors.rosterIds(repository.snapshot())).toEqual({ 'g-1': [VIEWER], 'g-2': [VIEWER] })
  rowsByKey.set('active_members', [...rowsByKey.get('active_members')!, seat('g-1', PEER)])
  await projection.applyChannel([{ kind: 'roster', chat_id: 'g-1', v: 2 }], '5', signal())
  await replaceChatRowsAndIdentities(repository, rows.filter(row => row.id !== 'g-2'), projection.identities(), undefined, projection.rosters)
  expect(imSelectors.rosterIds(repository.snapshot())).toEqual({ 'g-1': [VIEWER, PEER] })
})

it('publishes a trusted group mention while another conversation still needs a list read', async () => {
  const projection = createChatProjection(VIEWER)
  await projection.hydrate('5', signal())

  errorsByKey.set('rpc:my_list', { message: 'statement timeout' })
  await expect(projection.applyChannel([{ kind: 'reread', chat_ids: ['g-2'] }], '6', signal()))
    .rejects.toThrow('statement timeout')
  calls.length = 0

  const message = { chat_id: 'g-1', id: 'g-1-m2', seq: 2, created_at: '2026-11-04T00:00:00Z',
    preview: 'mention', content_type: 'text', sender_user_id: PEER, client_message_id: 'g-1-m2' }
  const rows = await projection.applyChannel([
    { kind: 'head_gap', group_id: message.chat_id, head_seq: 2 },
    { kind: 'news', chat_id: message.chat_id, order: 2, seq: message.seq, message_id: message.id,
      mine: false, calls_me: true, preview: message },
  ], '7', signal())

  const position = { message_id: message.id, seq: message.seq }
  expect(rows?.find(row => row.id === message.chat_id)).toMatchObject({
    calls: 1, first_call: position, first_unread: position, last_message_preview: message.preview,
  })
  expect(calls.filter(call => call.key === 'rpc:my_list')).toEqual([])
})

describe('warm start adopts the stored list', () => {
  it('reads nothing at start, nor on a refresh after the cursor moved', async () => {
    const stored = await storedList()
    const projection = createChatProjection(VIEWER, { rows: () => [], identity: () => undefined, profiles: () => ({}), durable: () => stored })
    expect((await projection.hydrate('9', signal())).map(row => row.id)).toEqual(['d-1', 'g-2', 'g-1'])
    expect(await projection.hydrate('40', signal())).toHaveLength(3)
    expect(calls).toEqual([])
  })

  it('an alias change re-assembles the stored DM from its own cells instead of dropping it', async () => {
    const stored = await storedList()
    const projection = createChatProjection(VIEWER, { rows: () => stored.rows, identity: () => undefined, profiles: () => ({}), durable: () => stored })
    await projection.hydrate('9', signal())
    // My alias for the peer reaches the list on our conversation's row (@@@line-carries): no table of aliases is read.
    const lines = rowsByKey.get('rpc:my_list') as Array<{ chat: { id: string } }>
    rowsByKey.set('rpc:my_list', lines.map(line => line.chat.id === 'd-1' ? { ...line, peer_alias: 'Buddy' } : line))
    const rows = await projection.advance([{ revision: '10', event: 'friendship_changed', chatId: null, entityId: PEER }], '10', signal())
    expect(rows!.find(row => row.id === 'd-1')).toMatchObject({ peer_user_id: PEER, peer_alias: 'Buddy' })
    expect(rows).toHaveLength(3)
    expect(wholeReads()).toBe(0)
    expect(calls.map(call => call.key).filter(key => key === 'chats' || key === 'contact_overrides')).toEqual([])
  })

  it('my name for a group changing reads that one row of my list, and no table', async () => {
    const stored = await storedList()
    const projection = createChatProjection(VIEWER, { rows: () => stored.rows, identity: () => undefined, profiles: () => ({}), durable: () => stored })
    await projection.hydrate('9', signal())
    calls.length = 0
    const lines = rowsByKey.get('rpc:my_list') as Array<{ chat: { id: string } }>
    rowsByKey.set('rpc:my_list', lines.map(line => line.chat.id === 'g-1' ? { ...line, alias: 'Team' } : line))
    const rows = await projection.advance([{ revision: '10', event: 'chat_meta_changed', chatId: 'g-1', entityId: null }], '10', signal())
    expect(rows!.find(row => row.id === 'g-1')?.alias).toBe('Team')
    expect(calls.map(call => [call.key, call.ids])).toEqual([['rpc:my_list', ['g-1']]])
  })

  it('a contact I have no conversation with reads nothing for the list (the contacts domain holds that alias)', async () => {
    const stored = await storedList()
    const projection = createChatProjection(VIEWER, { rows: () => stored.rows, identity: () => undefined, profiles: () => ({}), durable: () => stored })
    await projection.hydrate('9', signal())
    calls.length = 0
    const rows = await projection.advance([{ revision: '10', event: 'friendship_changed', chatId: null, entityId: 'u-group-only' }], '10', signal())
    // Nothing in the list changed: nothing is published, nothing read.
    expect(rows).toBeNull()
    expect(calls).toEqual([])
  })

  it('a stored person is still read when an operation names them', async () => {
    const stored = await storedList()
    const projection = createChatProjection(VIEWER, { rows: () => stored.rows, identity: () => undefined, profiles: () => ({}), durable: () => stored })
    await projection.advance([{ revision: '7', event: 'agent_changed', chatId: null, entityId: PEER }], '9', signal())
    expect(calls.filter(call => call.key === 'identity').flatMap(call => call.ids ?? [])).toContain(PEER)
    expect(wholeReads()).toBe(0)
  })

  it.each(['personal-delete', 'membership-removed'] as const)('replays %s while the app was closed into authoritative removal facts', async (kind) => {
    const stored = await storedList()
    const projection = createChatProjection(VIEWER, { rows: () => stored.rows, identity: () => undefined, profiles: () => ({}), durable: () => stored })
    await projection.hydrate('9', signal())
    expect(projection.isConversationDeleted('g-1')).toBe(false)
    expect(projection.isMembershipRevoked('g-1')).toBe(false)
    const members = rowsByKey.get('active_members') as Array<Record<string, unknown>>
    rowsByKey.set('active_members', kind === 'membership-removed'
      ? members.filter(row => row.chat_id !== 'g-1' || row.user_id !== VIEWER)
      : members.map(row => row.chat_id === 'g-1' && row.user_id === VIEWER
        ? { ...row, conversation_deleted_at: '2026-11-19T00:00:00Z' } : row))
    // My own deletion reaches the list as a row read (or the read once the channels are subscribed again after the app
    // was closed); a removal by someone else as `list removed` on user:, with no read.
    const lines = rowsByKey.get('rpc:my_list') as Array<{ chat: { id: string }; membership: Record<string, unknown> }>
    rowsByKey.set('rpc:my_list', lines.map(line => line.chat.id === 'g-1'
      ? { ...line, membership: { ...line.membership, conversation_deleted_at: '2026-11-19T00:00:00Z' } } : line))
    const rows = kind === 'personal-delete'
      ? await projection.applyChannel([{ kind: 'reread', chat_ids: ['g-1'] }], '10', signal())
      : await projection.applyChannel([{ kind: 'gone', chat_id: 'g-1', archived: false, seat: 'gone', list_v: '1' }], '10', signal())
    expect(rows!.map(row => row.id)).not.toContain('g-1')
    // Not listed any more, either way: my seat is gone (SPEC §2.1); the reason is the list event's, not the read's.
    expect(projection.isMembershipRevoked('g-1')).toBe(true)
    expect(wholeReads()).toBe(0)
  })

  it('does not invent a removal fact for a stale layout id absent from the stored snapshot', async () => {
    const complete = await storedList()
    const stored = { ...complete, rows: complete.rows.filter(row => row.id !== 'g-1') }
    const projection = createChatProjection(VIEWER, { rows: () => stored.rows, identity: () => undefined, profiles: () => ({}), durable: () => stored })
    await projection.hydrate('10', signal())
    expect(projection.isConversationDeleted('g-1')).toBe(false)
    expect(projection.isMembershipRevoked('g-1')).toBe(false)
    expect(calls).toEqual([])
  })

  it.each(['personal-delete', 'membership-removed', 'archived'] as const)('verifies a stale restored layout id after %s was already committed', async (kind) => {
    const complete = await storedList()
    const stored = { ...complete, rows: complete.rows.filter(row => row.id !== 'g-1') }
    const projection = createChatProjection(VIEWER, { rows: () => stored.rows, identity: () => undefined, profiles: () => ({}), durable: () => stored })
    await projection.hydrate('10', signal())
    // My seat is read with its row: deleted for me or removed, my_list leaves g-1 out (SPEC §2.1: not listed = gone).
    const lines = rowsByKey.get('rpc:my_list') as Array<{ chat: Record<string, unknown> & { id: string } }>
    rowsByKey.set('rpc:my_list', kind === 'archived'
      ? lines.map(line => line.chat.id === 'g-1' ? { ...line, chat: { ...line.chat, status: 'archived' } } : line)
      : lines.filter(line => line.chat.id !== 'g-1'))
    await projection.readRestoredLayoutMemberships(['g-1', 'g-1'], '10', signal())
    expect(projection.isMembershipRevoked('g-1')).toBe(kind !== 'archived')
    expect(projection.isConversationArchived('g-1')).toBe(kind === 'archived')
    // @@@restored-layout: the id is read as any row is (reread): its row with my seat and the conversation, and the
    // group's roster beside it; the conversation table is not read (the row carries its status).
    expect(calls.map(call => [call.key, call.ids])).toEqual([['rpc:my_list', ['g-1']], ['rpc:list_rosters', ['g-1']]])
    await projection.readRestoredLayoutMemberships(['g-1'], '10', signal())
    expect(calls, 'a row read once holds a cell: nothing is read again').toHaveLength(2)
  })

  it('a failed restored-id read retains the unknown block and is not retried on publication or unrelated journal work', async () => {
    const stored = await storedList()
    const projection = createChatProjection(VIEWER, { rows: () => stored.rows, identity: () => undefined, profiles: () => ({}), durable: () => stored })
    await projection.hydrate('10', signal())
    errorsByKey.set('rpc:my_list', { message: 'offline' })
    await expect(projection.readRestoredLayoutMemberships(['g-1'], '10', signal())).rejects.toThrow('offline')
    expect(projection.isConversationDeleted('g-1')).toBe(false)
    expect(projection.isMembershipRevoked('g-1')).toBe(false)
    await projection.readRestoredLayoutMemberships(['g-1'], '10', signal())
    errorsByKey.clear()
    await projection.advance([{ revision: '11', event: 'chat_meta_changed', chatId: 'g-2', entityId: null }], '11', signal())
    expect(calls.filter(call => call.key === 'rpc:my_list' && call.ids?.includes('g-1'))).toHaveLength(1)
    expect(projection.current().map(row => row.id)).toContain('g-1')
  })

  it('a whole read again is one my_list read and says the revision it is as of; without again it takes the one made', async () => {
    const projection = createChatProjection(VIEWER, { rows: () => [], identity: () => undefined, profiles: () => ({}), durable: () => null })
    await projection.hydrate('9', signal())
    expect((await projection.readWhole('9', signal(), false)).revision).toBe('0')
    expect(wholeReads()).toBe(1)
    const again = await projection.readWhole('9', signal(), true)
    expect(wholeReads()).toBe(2)
    expect(again.rows).toHaveLength(3)
  })

  it('without a whole stored list it reads the whole list and every group roster once: no key set, no member rows, no aliases', async () => {
    const projection = createChatProjection(VIEWER, { rows: () => [], identity: () => undefined, profiles: () => ({}), durable: () => null })
    expect(await projection.hydrate('9', signal())).toHaveLength(3)
    expect(wholeReads()).toBe(1)
    expect(calls.filter(call => call.key !== 'rpc:my_list' && call.key !== 'identity').map(call => [call.key, call.ids])).toEqual([['rpc:list_rosters', undefined]])
  })
})

// #1477: exercise the real durable projection, repository transaction and sidebar label,
// with a deferred initial identity GET rather than a timing-dependent sleep.
describe('identity publication ordering', () => {
  async function fixture() {
    const { createMemoryLocalSyncDb } = await import('../../../../apps/desktop/src/lib/localSyncDb')
    const { openImRepository, imSelectors, replaceChatRowsAndIdentities } = await import('../../../../apps/desktop/src/lib/imRepository')
    const { chatDisplayName } = await import('@gugu/core/shared/ui/chatModels')
    const stored = await storedList()
    stored.rows = stored.rows.map(row => row.id === 'd-1' ? { ...row, peer_alias: null } : row)
    stored.identities = stored.identities.map(identity => identity.id === PEER
      ? { ...identity, display_name: 'Codex 1', avatar: '/old.png' } : identity)
    const repository = await openImRepository(VIEWER, { adapter: createMemoryLocalSyncDb(), initialize: async () => {} })
    await replaceChatRowsAndIdentities(repository, stored.rows, stored.identities)
    const held = () => imSelectors.identitiesById(repository.snapshot())
    const projection = createChatProjection(VIEWER, {
      rows: () => imSelectors.chats(repository.snapshot()),
      identity: id => held()[id],
      profiles: () => imSelectors.profilesById(repository.snapshot()),
      durable: () => stored,
    })
    await projection.hydrate('9', signal())
    // A by-id read answers the full row.
    const latest = displayIdentity(PEER, { ...held()[PEER]!, display_name: 'hello', avatar: '/new.png' })
    const publish = async (rows: ChatItem[], deferred = false) => replaceChatRowsAndIdentities(repository, rows, deferred ? projection.identities : projection.identities())
    const label = () => {
      const row = imSelectors.chats(repository.snapshot()).find(row => row.id === 'd-1')!
      return chatDisplayName(row, held()[PEER]?.display_name)
    }
    return { repository, projection, held, latest, publish, label }
  }
  function deferredIdentity() {
    let resolve!: (rows: DisplayIdentity[]) => void
    delayedIdentities = new Promise(done => { resolve = done })
    return resolve
  }

  it('keeps the new sidebar name and avatar when Pin publishes after a delayed initial GET', async () => {
    const f = await fixture()
    try {
      const resolve = deferredIdentity()
      const { readDisplayIdentities } = await import('../../../../apps/desktop/src/lib/identityReadAdapter')
      const initialGet = readDisplayIdentities([PEER]).then(rows => f.repository.putIdentities(rows))
      expect(f.label()).toBe('Codex 1')
      resolve([f.latest])
      await initialGet
      expect(f.label()).toBe('hello')
      calls.length = 0
      // Pinned on another device: if the list holds no seat for it, the event reads the row, which carries the seat.
      const lines = rowsByKey.get('rpc:my_list') as Array<{ chat: { id: string }; membership: Record<string, unknown> }>
      rowsByKey.set('rpc:my_list', lines.map(line => line.chat.id === 'd-1'
        ? { ...line, membership: { ...line.membership, is_pinned: true, version: 2, list_v: '1' } } : line))
      rowsByKey.set('active_members', [seat('d-1', PEER), { ...seat('d-1', VIEWER), is_pinned: true, version: 2 }])
      const rows = await f.projection.applyChannel([{ kind: 'seat', chat_id: 'd-1', list_v: '1', settings_version: 2, is_pinned: true }], '10', signal())
      await f.publish(rows!)
      expect(f.label()).toBe('hello')
      expect(f.held()[PEER]!.avatar).toBe('/new.png')
      expect(f.repository.snapshot().chat.find(row => row.id === 'd-1')!.value.is_pinned).toBe(true)
      expect(calls.filter(call => call.key === 'identity')).toHaveLength(0)
    } finally { f.repository.close() }
  })

  it('does not let a delayed projection GET overwrite an identity changed while it was in flight', async () => {
    const f = await fixture()
    try {
      const old = displayIdentity(PEER, f.held()[PEER]!)
      const resolve = deferredIdentity()
      const reading = f.projection.advance([{ revision: '10', event: 'agent_changed', chatId: null, entityId: PEER }], '10', signal())
      await vi.waitFor(() => expect(calls.some(call => call.key === 'identity')).toBe(true))
      await f.repository.putIdentities([f.latest])
      resolve([old])
      await f.publish((await reading)!)
      expect(f.label()).toBe('hello')
      expect(f.held()[PEER]!.avatar).toBe('/new.png')
    } finally { f.repository.close() }
  })

  it('selects identities inside the queued repository write, after an earlier fresh publication', async () => {
    const f = await fixture()
    try {
      let release!: () => void
      const barrier = new Promise<void>(done => { release = done })
      const pending = f.repository.transaction(async () => { await barrier })
      const fresh = f.repository.putIdentities([f.latest])
      const publication = f.publish(f.projection.current(), true)
      release()
      await Promise.all([pending, fresh, publication])
      expect(f.label()).toBe('hello')
      expect(f.held()[PEER]!.avatar).toBe('/new.png')
    } finally { f.repository.close() }
  })

  it('still publishes a fresh identity read and retains the list identity closure', async () => {
    const f = await fixture()
    try {
      delayedIdentities = Promise.resolve([f.latest])
      const rows = await f.projection.advance([{ revision: '10', event: 'agent_changed', chatId: null, entityId: PEER }], '10', signal())
      await f.publish(rows!)
      expect(f.label()).toBe('hello')
      expect(f.held()[PEER]!.avatar).toBe('/new.png')
      expect(f.repository.snapshot().chat).toHaveLength(3)
    } finally { f.repository.close() }
  })
})

it('publishes a newly listed DM together with its previously unknown identity', async () => {
  const { createMemoryLocalSyncDb } = await import('../../../../apps/desktop/src/lib/localSyncDb')
  const { openImRepository, imSelectors, replaceChatRowsAndIdentities } = await import('../../../../apps/desktop/src/lib/imRepository')
  const stored = await storedList()
  const repository = await openImRepository(VIEWER, { adapter: createMemoryLocalSyncDb(), initialize: async () => {} })
  try {
    await replaceChatRowsAndIdentities(repository, stored.rows, stored.identities)
    const projection = createChatProjection(VIEWER, {
      rows: () => imSelectors.chats(repository.snapshot()),
      identity: id => imSelectors.identitiesById(repository.snapshot())[id],
      profiles: () => imSelectors.profilesById(repository.snapshot()),
      durable: () => stored,
    })
    await projection.hydrate('9', signal())
    rowsByKey.set('active_members', [...rowsByKey.get('active_members')!, seat('d-new', VIEWER), seat('d-new', 'new-peer')])
    rowsByKey.set('chats', [...rowsByKey.get('chats')!, chatRow('d-new', 'dm', '2026-11-25T00:00:00Z')])
    rowsByKey.set('rpc:my_list', [...rowsByKey.get('rpc:my_list')!, { chat: chatRow('d-new', 'dm', '2026-11-25T00:00:00Z'), membership: seat('d-new', VIEWER),
      latest_seq: 0, head_seq: null, first_unread: null, calls: 0, first_call: null, preview: null }])
    // It reaches the list as `list joined` on my channel: that row is read whole.
    const rows = await projection.applyChannel([{ kind: 'reread', chat_ids: ['d-new'] }], '10', signal())
    await replaceChatRowsAndIdentities(repository, rows!, projection.identities)
    expect(imSelectors.chats(repository.snapshot()).find(row => row.id === 'd-new')?.peer_user_id).toBe('new-peer')
    expect(imSelectors.identitiesById(repository.snapshot())['new-peer']?.display_name).toBe('name-new-peer')
  } finally { repository.close() }
})

describe('projection lifecycle and scheduler', () => {
  it('keeps non-list journal observations out of a hydrated projection', async () => {
    const { createAccountRevisionCoordinator } = await import('../../../../apps/desktop/src/lib/accountRevisionCoordinator')
    const { createMemoryLocalSyncDb } = await import('../../../../apps/desktop/src/lib/localSyncDb')
    const { imSelectors, openImRepository } = await import('../../../../apps/desktop/src/lib/imRepository')
    const repository = await openImRepository(VIEWER, { adapter: createMemoryLocalSyncDb(), initialize: async () => {} })
    const cursor = () => (imSelectors.syncState('account-revision-cursor')(repository.snapshot()) as { revision: string }).revision
    await repository.transaction(tx => tx.putSyncState('account-revision-cursor', { revision: '5' }))
    const workspaceChange = { revision: '6', event: 'workspace_changed', payload: { chat_id: 'd-1', entity_id: PEER } }
    const laterChange = { revision: '7', event: 'chat_members_changed', payload: { chat_id: 'd-1', user_id: VIEWER } }
    const coordinator = createAccountRevisionCoordinator(VIEWER, repository, {
      syncSince: async cursor => ({ operations: cursor === '5' ? [workspaceChange, laterChange] : [], hasMore: false }),
      subscribeWake: () => () => undefined,
      resnapshot: async () => { throw new Error('unexpected account snapshot') },
    })
    const workspace = vi.fn(), members = vi.fn()
    coordinator.subscribe('workspace_changed', workspace, () => undefined)
    coordinator.subscribe('chat_members_changed', members, () => undefined)
    const projection = createChatProjection(VIEWER)
    const runSignal = signal()
    const detach = projection.attach({ subscribe: coordinator.subscribe, cursor, signal: () => runSignal, publish: async () => undefined,
      topics: { subscribe: () => undefined, unsubscribe: () => undefined } })
    try {
      const rows = await projection.hydrate('5', runSignal)
      calls.length = 0
      coordinator.start()
      await coordinator.whenIdle()
      expect(workspace.mock.calls).toEqual([[[workspaceChange]]])
      expect(members.mock.calls).toEqual([[[laterChange]]])
      expect(cursor()).toBe('7')
      expect(repository.snapshot().view.filter(row => row.key.startsWith('account-revision-operation:'))).toEqual([])
      expect(projection.current()).toBe(rows)
      expect(calls).toEqual([])
    } finally {
      detach()
      coordinator.stop()
      repository.close()
    }
  })

  it('clears local archive evidence when resetting the reader', async () => {
    const projection = createChatProjection(VIEWER)
    const chats = rowsByKey.get('chats') as Array<ReturnType<typeof chatRow>>
    const lines = rowsByKey.get('rpc:my_list') as Array<{ chat: ReturnType<typeof chatRow> }>
    const archiveGroup = (row: ReturnType<typeof chatRow>) => row.id === 'g-2' ? { ...row, status: 'archived' } : row
    rowsByKey.set('chats', chats.map(archiveGroup))
    rowsByKey.set('rpc:my_list', lines.map(line => ({ ...line, chat: archiveGroup(line.chat) })))
    await projection.hydrate('5', signal())
    expect(projection.isConversationArchived('g-2')).toBe(true)
    projection.reset()
    expect(projection.current()).toEqual([])
    expect(projection.ledger()).toEqual([])
    expect(projection.isConversationArchived('g-2')).toBe(false)
    rowsByKey.set('chats', chats)
    rowsByKey.set('rpc:my_list', lines)
    expect((await projection.hydrate('8', signal())).map(row => row.id)).toEqual(['d-1', 'g-2', 'g-1'])
  })

  it('releases a failed entity wave onto its read clock: the next observation does not read it again (SPEC §2.3)', async () => {
    const projection = createChatProjection(VIEWER)
    await projection.hydrate('5', signal())
    const reread = () => projection.applyChannel([{ kind: 'reread', chat_ids: ['g-1'] }], '6', signal())
    errorsByKey.set('rpc:my_list', { message: 'Line server unavailable' })
    await expect(reread()).rejects.toThrow('Line server unavailable')
    expect(projection.ledger().at(-1)).toMatchObject({ ok: false, error: 'Line server unavailable' })
    errorsByKey.delete('rpc:my_list')
    // The key waits on its clock (listChannelLines.test.ts: the clock and a channel standing read it).
    expect(await reread()).toBeNull()
    expect(projection.ledger().at(-1)).toMatchObject({ ok: true, requests: 0 })
  })
})

// A list read answers who people are, never their profile: only a full row settles what agent_changed says of a person.
describe('a changed profile is read again', () => {
  async function fixture() {
    const { createMemoryLocalSyncDb } = await import('../../../../apps/desktop/src/lib/localSyncDb')
    const { openImRepository, imSelectors, replaceChatRowsAndIdentities } = await import('../../../../apps/desktop/src/lib/imRepository')
    const person = (bio: string) => displayIdentity(PEER, { display_name: `name-${PEER}`, bio })
    const stored = await storedList()
    const repository = await openImRepository(VIEWER, { adapter: createMemoryLocalSyncDb(), initialize: async () => {} })
    await replaceChatRowsAndIdentities(repository, stored.rows, stored.identities)
    await repository.putIdentities([person('old')])
    const projection = createChatProjection(VIEWER, {
      rows: () => imSelectors.chats(repository.snapshot()),
      identity: id => imSelectors.identitiesById(repository.snapshot())[id],
      profiles: () => imSelectors.profilesById(repository.snapshot()),
      durable: () => stored,
    })
    await projection.hydrate('9', signal())
    delayedIdentities = Promise.resolve([person('new'), displayIdentity(VIEWER)])
    calls.length = 0
    const publish = () => replaceChatRowsAndIdentities(repository, projection.current(), projection.identities)
    const bio = () => imSelectors.profilesById(repository.snapshot())[PEER]?.bio
    const fullReads = () => calls.filter(call => call.key === 'identity' && call.ids?.includes(PEER)).length
    return { repository, projection, person, publish, bio, fullReads }
  }
  type Projection = ReturnType<typeof createChatProjection>
  const changed = (projection: Projection) => projection.advance([{ revision: '10', event: 'agent_changed', chatId: null, entityId: PEER }], '10', signal())
  const rowRead = (projection: Projection) => projection.applyChannel([{ kind: 'reread', chat_ids: ['d-1'] }], '10', signal())

  it.each<[string, (projection: Projection) => Promise<unknown>]>([
    ['the event alone', changed],
    ['after a whole list read at the same cursor', async (projection) => { await projection.readWhole('10', signal(), true); await changed(projection) }],
    ['after one row read at the same cursor', async (projection) => { await rowRead(projection); await changed(projection) }],
    ['in one batch with a row read', projection => Promise.all([rowRead(projection), changed(projection)])],
    ['after a whole list read at an older cursor', async (projection) => { await projection.readWhole('9', signal(), true); await changed(projection) }],
  ])('%s: one full read, and the new profile is stored', async (_order, act) => {
    const f = await fixture()
    try {
      await act(f.projection)
      await f.publish()
      expect({ bio: f.bio(), fullReads: f.fullReads() }).toEqual({ bio: 'new', fullReads: 1 })
      // The same revision again is free.
      await changed(f.projection)
      expect(f.fullReads()).toBe(1)
    } finally { f.repository.close() }
  })

  it('a later list publication does not take back a profile another reader stored since', async () => {
    const f = await fixture()
    try {
      await changed(f.projection)
      await f.publish()
      await f.repository.putIdentities([f.person('saved here')])
      await f.publish()
      expect(f.bio()).toBe('saved here')
    } finally { f.repository.close() }
  })

  // The save changes the profile only, so the identity stays the object it was: it cannot tell that the read is old.
  it.each(['while the read is in flight', 'after it answered, before it is published'])('a slow read of the old row does not take back a profile saved %s', async (moment) => {
    const f = await fixture()
    try {
      let answer!: (rows: DisplayIdentity[]) => void
      delayedIdentities = new Promise(done => { answer = done })
      const reading = changed(f.projection)
      await vi.waitFor(() => expect(f.fullReads()).toBe(1))
      const save = () => f.repository.putIdentities([f.person('saved here')])
      const old = [displayIdentity(PEER, { display_name: `name-${PEER}`, bio: 'read before the save' }), displayIdentity(VIEWER)]
      if (moment.startsWith('while')) { await save(); answer(old); await reading } else { answer(old); await reading; await save() }
      await f.publish()
      expect(f.bio()).toBe('saved here')
    } finally { f.repository.close() }
  })

  it('a profile read that changed nothing is not published again', async () => {
    const f = await fixture()
    try {
      delayedIdentities = Promise.resolve([f.person('old')])
      await changed(f.projection)
      await f.publish()
      expect(f.projection.identities()).toBe(f.projection.identities())
      expect(f.bio()).toBe('old')
    } finally { f.repository.close() }
  })
})
