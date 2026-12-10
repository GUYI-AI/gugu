// @vitest-environment jsdom
// @@@departed-person — somebody who sits in no room of mine any more still speaks in old messages, and no event tells me
// when they change name or are removed. Opening a conversation reads those its messages name, in one read; the same
// opening does not read them twice.
import { beforeEach, expect, it, vi } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { displayIdentity, message } from '../../../support/testHarness'
import { listRostersAnswer, myListAnswer } from '../../../support/myListAnswer'
import type { DisplayIdentity } from '../../../../apps/desktop/src/lib/displayIdentity'

const ME = 'u-me', LEFT = 'u-left', HERE = 'u-here', AT = '2026-12-01T00:00:00Z'
const server = { people: {} as Record<string, Partial<DisplayIdentity>>, reads: [] as string[][], fail: false }
const person = (id: string) => displayIdentity(id, { type: 'human', display_name: id, ...server.people[id] })
const seat = (chat_id: string, user_id: string) => ({ chat_id, user_id, last_read_seq: 0, version: 1, notification_level: 'all', is_pinned: false, updated_at: AT, joined_at: AT, inbox_published_at: AT, list_v: 0 })
const row = { chat: { id: 'g', public_id: 1, kind: 'group', status: 'active', name: 'G', avatar_url: null, created_at: AT, next_message_seq: 2, pinned_message_id: null }, membership: seat('g', ME), latest_seq: 1, head_seq: 1, first_unread: null, calls: 0, first_call: null,
  preview: { chat_id: 'g', id: 'm1', created_at: AT, preview: 'hi', seq: 1, content_type: 'text', sender_user_id: LEFT, client_message_id: 'm1' } }
const direct = { on: false }
const seats = [seat('g', ME), seat('g', HERE)]
function rpc(fn: string, args: { p_chat_ids?: string[] } = {}) {
  let data: unknown = []
  if (fn === 'my_list') data = myListAnswer([direct.on ? { ...row, chat: { ...row.chat, kind: 'dm' } } : row] as never, args.p_chat_ids, seats, ME)
  if (fn === 'list_rosters') data = listRostersAnswer(direct.on ? [] : seats, args.p_chat_ids, ME, () => true)
  const chain: unknown = new Proxy(function noop() {}, { get: (_t, prop) => prop === 'then' ? (done: (v: unknown) => unknown) => Promise.resolve({ data, error: null }).then(done) : () => chain })
  return chain
}
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ chatDb: { from: (table: string) => rpc(table), rpc }, identityDb: { from: (table: string) => rpc(table), rpc } }))
vi.mock('../../../../apps/desktop/src/lib/identityReadAdapter', () => ({ readDisplayIdentities: async (ids: string[], reader: string) => {
  if (reader === 'message-window') server.reads.push([...ids].sort())
  if (server.fail) throw new Error('REST request timed out')
  return ids.map(person)
} }))
vi.mock('../../../../apps/desktop/src/lib/messageIngest', () => ({ ingestMessages: async () => undefined, initializeMessages: () => undefined, retireClosedMessageAccount: async () => undefined }))
const { createChatProjection } = await import('../../../../apps/desktop/src/lib/chatProjection')
const { openImRepository, imSelectors, replaceChatRowsAndIdentities } = await import('../../../../apps/desktop/src/lib/imRepository')
const { createMemoryLocalSyncDb } = await import('../../../../apps/desktop/src/lib/localSyncDb')
const { completeWindowIdentities } = await import('../../../../apps/desktop/src/lib/chatMessageWindowPublication')
const { identityFromRow } = await import('../../../../apps/desktop/src/lib/displayIdentity')
const { ChatWindowCache } = await import('../../../../apps/desktop/src/store/chatWindowCache')

const signal = () => new AbortController().signal
const said = (seq: number, sender_user_id: string, extra: Partial<MessageItem> = {}) => message({ id: `m${seq}`, chat_id: 'g', seq, sender_user_id, content: 'hi', ...extra })
beforeEach(() => { server.people = {}; server.reads = []; server.fail = false })

async function start() {
  const repository = await openImRepository(ME, { adapter: createMemoryLocalSyncDb(), initialize: async () => {} })
  const projection = createChatProjection(ME, { rows: () => imSelectors.chats(repository.snapshot()), identity: (id) => imSelectors.identitiesById(repository.snapshot())[id], profiles: () => imSelectors.profilesById(repository.snapshot()), durable: () => null })
  const publish = (rows: never) => replaceChatRowsAndIdentities(repository, rows, projection.identities(), undefined, projection.rosters)
  const comeBack = async (revision: string) => publish((await projection.readWhole(revision, signal(), true)).rows as never)
  await publish(await projection.hydrate('5', signal()) as never)
  await comeBack('6') // the rosters
  server.reads = []
  const cache = new ChatWindowCache(ME)
  return {
    repository, comeBack,
    name: (id: string) => imSelectors.identitiesById(repository.snapshot())[id]?.display_name,
    /** A surface shows the conversation until it calls the answer. */
    show: () => cache.subscribe('g', () => {}),
    /** Rows land in the window, as an opening and a refresh end. */
    land: (rows: MessageItem[]) => { cache.set('g', rows); return completeWindowIdentities(repository, 'g', cache.shownRows('g'), cache.peopleRead('g')) },
  }
}

it('a sender who left and then changed name: coming back and opening the conversation again shows the name they have now', async () => {
  server.people[LEFT] = { display_name: 'Old name' }
  const { show, land, name, comeBack } = await start()
  const close = show()
  await land([said(1, LEFT)])
  expect(name(LEFT)).toBe('Old name')
  close()
  server.people[LEFT] = { display_name: 'New name' }
  await comeBack('9')
  show()
  await land([said(1, LEFT)])
  expect(name(LEFT)).toBe('New name')
  expect(server.reads).toEqual([[LEFT], [LEFT]])
})

it('one opening reads a person once: messages that land later read only who is new to it, somebody seated in a room of mine is never read', async () => {
  const { show, land } = await start()
  const close = show()
  await land([said(5, LEFT), said(6, HERE), said(7, ME)])
  await land([said(5, LEFT), said(6, HERE), said(7, ME)])
  await land([said(8, LEFT)])
  expect(server.reads).toEqual([[LEFT]])
  await land([said(9, 'new-here', { reply_to_sender_user_id: 'quoted' }), said(10, HERE, { to_user_ids: ['called', '*'] })])
  expect(server.reads).toEqual([[LEFT], ['called', 'new-here', 'quoted']])
  close()
  // Not shown by any surface: rows that still land read nobody who is held.
  await land([said(11, LEFT)])
  expect(server.reads).toHaveLength(2)
})

it('a second surface on the same conversation is the same opening; a failed read is asked again', async () => {
  const { show, land, name } = await start()
  const first = show()
  server.fail = true
  await expect(land([said(1, LEFT)])).rejects.toThrow('timed out')
  server.fail = false
  await Promise.all([land([said(1, LEFT)]), land([said(1, LEFT)])])
  const second = show()
  first()
  await land([said(1, LEFT)])
  second()
  expect([name(LEFT), server.reads]).toEqual([LEFT, [[LEFT], [LEFT]]])
})

it('in a direct conversation neither of the two is read: it has no stored roster, and what changes about them reaches me', async () => {
  direct.on = true
  try {
    const { show, land, repository } = await start()
    expect(repository.snapshot().membership).toEqual([])
    show()
    await land([said(1, HERE), said(2, ME)])
    expect(server.reads).toEqual([])
  } finally { direct.on = false }
})

it('a removed person changes no more: not read again', async () => {
  const { repository, show, land } = await start()
  await repository.putIdentities([displayIdentity(LEFT, { removed_at: AT })])
  show()
  await land([said(1, LEFT)])
  expect(server.reads).toEqual([])
})

it('an archived agent of mine in old messages: its name and its machine come with the others in one read, its profile held or not', async () => {
  const { repository, show, land, name } = await start()
  const archived = (id: string, device_id: string) => displayIdentity(id, { type: 'agent', owner_user_id: ME, display_name: 'Before', device_id, session_archived_at: AT })
  await repository.putIdentities([archived('mine-read', 'old-mac'), identityFromRow(archived('mine-unread', 'old-mac'))])
  for (const id of ['mine-read', 'mine-unread']) server.people[id] = { ...archived(id, 'my-phone'), display_name: 'Now' }
  show()
  await land([said(1, 'mine-read'), said(2, LEFT), said(3, 'mine-unread')])
  expect(server.reads).toEqual([['mine-read', 'mine-unread', LEFT].sort()])
  expect(['mine-read', 'mine-unread'].map((id) => [name(id), imSelectors.profilesById(repository.snapshot())[id]?.device_id])).toEqual([['Now', 'my-phone'], ['Now', 'my-phone']])
})

it('a window of 40 messages, each by somebody else who left and quoting another: 80 people, one read', async () => {
  const { show, land } = await start()
  show()
  await land(Array.from({ length: 40 }, (_, index) => said(index + 1, `sender-${index}`, { reply_to_sender_user_id: `quoted-${index}` })))
  expect(server.reads.map((ids) => ids.length)).toEqual([80])
})
