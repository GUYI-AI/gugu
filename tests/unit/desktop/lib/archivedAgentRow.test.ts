// @vitest-environment jsdom
// What a device shows of my archived agent's old direct conversation when it never read that agent's profile: the archive
// time is in the profile, and no one reads an archived agent's. The server does not list the conversation, so it is not needed.
import { beforeEach, expect, it, vi } from 'vitest'
import { displayIdentity } from '../../../support/testHarness'
import { listRostersAnswer, myListAnswer } from '../../../support/myListAnswer'
import { identityFromRow, type DisplayIdentity } from '../../../../apps/desktop/src/lib/displayIdentity'
import type { ChatItem } from '@gugu/core/shared/types/chat'

const ME = 'u-me', AGENT = 'u-agent', LIVE = 'u-live', AT = '2026-12-01T00:00:00Z'
const server = { archived: false, reads: [] as string[] }
const person = (id: string): DisplayIdentity => displayIdentity(id, { type: 'agent', owner_user_id: ME, display_name: id, session_archived_at: id === AGENT && server.archived ? AT : null })
const seat = (chat_id: string, user_id: string) => ({ chat_id, user_id, last_read_seq: 0, version: 1, notification_level: 'all', is_pinned: false,
  updated_at: AT, joined_at: AT, inbox_published_at: AT, list_v: 0 })
const line = (id: string, peer: string) => ({ chat: { id, public_id: null, kind: 'dm', status: 'active', name: null, avatar_url: null, created_at: AT, next_message_seq: 2, pinned_message_id: null },
  membership: seat(id, ME), latest_seq: 1, head_seq: null, first_unread: null, calls: 0, first_call: null,
  preview: { chat_id: id, id: id + '-m1', created_at: AT, preview: 'hi', seq: 1, content_type: 'text', sender_user_id: peer, client_message_id: id + '-m1' } })
// The server's seat rule: my_list does not list my archived agent's direct conversation (gugu-supabase proves it in myList.test.ts).
const rows = () => [line('d-live', LIVE), ...(server.archived ? [] : [line('d-agent', AGENT)])]
const seats = [seat('d-agent', ME), seat('d-agent', AGENT), seat('d-live', ME), seat('d-live', LIVE)]
function rpc(fn: string, args: { p_chat_ids?: string[] } = {}) {
  let data: unknown = []
  if (fn === 'my_list') { const answer = myListAnswer(rows() as never, args.p_chat_ids, seats, ME); data = { ...answer, people: answer.people.map(p => identityFromRow(person(p.id))) } }
  if (fn === 'list_rosters') data = listRostersAnswer(seats, args.p_chat_ids, ME, () => false)
  const chain: unknown = new Proxy(function noop() {}, { get: (_t, prop) => prop === 'then'
    ? (done: (v: unknown) => unknown) => Promise.resolve({ data, error: null }).then(done) : () => chain })
  return chain
}
vi.mock('../../../../apps/desktop/src/lib/supabase', () => ({ chatDb: { from: (t: string) => rpc(t), rpc }, identityDb: { from: (t: string) => rpc(t), rpc } }))
vi.mock('../../../../apps/desktop/src/lib/identityReadAdapter', () => ({ readDisplayIdentities: async (ids: string[]) => { server.reads.push(...ids); return ids.map(person) } }))
vi.mock('../../../../apps/desktop/src/lib/messageIngest', () => ({ ingestMessages: async () => undefined, initializeMessages: () => undefined, retireClosedMessageAccount: async () => undefined }))

const { createChatProjection } = await import('../../../../apps/desktop/src/lib/chatProjection')
const { openImRepository, imSelectors, replaceChatRowsAndIdentities } = await import('../../../../apps/desktop/src/lib/imRepository')
const { createMemoryLocalSyncDb } = await import('../../../../apps/desktop/src/lib/localSyncDb')
const { sendableConversations } = await import('../../../../apps/desktop/src/components/chat/forwardMessageUtils')
const { isArchivedOwnedAgent } = await import('../../../../apps/desktop/src/lib/ownedAgentConversation')
const { adoptOptimisticChatRow } = await import('../../../../apps/desktop/src/lib/optimisticChatIdentity')
const { completeWindowIdentities } = await import('../../../../apps/desktop/src/lib/chatMessageWindowPublication')
const signal = () => new AbortController().signal

async function device() {
  const repository = await openImRepository(ME, { adapter: createMemoryLocalSyncDb(), initialize: async () => {} })
  const projection = createChatProjection(ME, {
    rows: () => imSelectors.chats(repository.snapshot()), identity: id => imSelectors.identitiesById(repository.snapshot())[id],
    profiles: () => imSelectors.profilesById(repository.snapshot()), durable: () => null })
  const publish = (list: readonly ChatItem[]) => replaceChatRowsAndIdentities(repository, list, projection.identities(), undefined, projection.rosters)
  // The chat list's filter (useLiveSidebarChats) and the one all four «send to» lists share.
  const shown = (extra: ChatItem[] = []) => {
    const state = repository.snapshot(), chats = [...imSelectors.chats(state), ...extra]
    const identitiesById = imSelectors.identitiesById(state), profilesById = imSelectors.profilesById(state)
    return {
      list: chats.filter(chat => !isArchivedOwnedAgent(identitiesById[chat.peer_user_id!], profilesById[chat.peer_user_id!], ME)).map(chat => chat.id).sort(),
      sendTo: sendableConversations(chats, { ownerId: ME, query: '', displayName: chat => chat.id, identitiesById, profilesById }).chats.map(chat => chat.id).sort(),
    }
  }
  return { repository, projection, publish, shown, profile: (id: string) => imSelectors.profilesById(repository.snapshot())[id] }
}
const both = (ids: string[]) => ({ list: ids, sendTo: ids })
const optimistic = { id: 'd-agent', kind: 'dm', status: 'active', name: '', peer_user_id: AGENT, created_at: AT, last_message_at: AT, last_message_preview: 'hi',
  last_read_seq: 0, next_message_seq: 2, pinned_message_id: null } as unknown as ChatItem
beforeEach(() => { server.archived = false; server.reads.length = 0 })

it('a new device, the agent archived before: the row never comes, and the agent is not read', async () => {
  server.archived = true
  const d = await device()
  await d.publish(await d.projection.hydrate('5', signal()))
  expect(d.shown()).toEqual(both(['d-live'])); expect(server.reads).not.toContain(AGENT)
})
it('archived while this device holds the row without a profile: the list event takes it off, the agent is not read', async () => {
  const d = await device()
  await d.publish(await d.projection.hydrate('5', signal()))
  expect(d.shown()).toEqual(both(['d-agent', 'd-live'])); expect(d.profile(AGENT)).toBeUndefined()
  server.archived = true
  await d.publish((await d.projection.applyChannel([{ kind: 'gone', chat_id: 'd-agent', archived: false, seat: 'kept', list_v: '1' }], '5', signal()))!)
  expect(d.shown()).toEqual(both(['d-live'])); expect(server.reads).not.toContain(AGENT)
})
it('archived while this device was away: the whole list read on coming back takes the row off', async () => {
  const d = await device()
  await d.publish(await d.projection.hydrate('5', signal()))
  server.archived = true
  await d.projection.readWhole('9', signal(), true)
  await d.publish(d.projection.current())
  expect(d.shown()).toEqual(both(['d-live']))
})
it('a row this device adds itself, the agent unknown to it: the read before the row brings the archive time', async () => {
  server.archived = true
  const d = await device()
  await d.publish(await d.projection.hydrate('5', signal()))
  const added: ChatItem[] = []
  expect(adoptOptimisticChatRow({ chat: optimistic, repository: d.repository, ledger: { rememberOptimistic: () => undefined }, refresh: () => undefined, applyRow: row => { added.push(row) } })).toBe(true)
  await vi.waitFor(() => expect(added).toHaveLength(1))
  expect(d.shown(added)).toEqual(both(['d-live']))
})
it('known behaviour: a row this device adds itself, the agent known without its profile, shows until the opened window reads the profile', async () => {
  const d = await device()
  await d.publish(await d.projection.hydrate('5', signal()))
  server.archived = true
  await d.projection.readWhole('9', signal(), true)
  await d.publish(d.projection.current())
  await d.repository.transaction(tx => { tx.putIdentity(identityFromRow(person(AGENT))) })
  // The row is handed to the lists' filter as it is; the click that adds it is not run here.
  expect(d.shown([optimistic])).toEqual(both(['d-agent', 'd-live']))
  await completeWindowIdentities(d.repository, 'd-agent', [{ id: 'm', chat_id: 'd-agent', sender_user_id: AGENT, content: 'hi', seq: 1 } as never], new Set())
  expect(d.shown([optimistic])).toEqual(both(['d-live']))
})
