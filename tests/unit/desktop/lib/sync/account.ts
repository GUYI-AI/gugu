import { vi } from 'vitest'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { resetServer, server as socketServer } from '../../../../support/realtimeServer'
import { link } from '../../../../../apps/desktop/src/lib/connection/link'
import { createServer, ME, type Sent } from './server'

/**
 * One account's list as the app puts it together (accountList.ts), over the document's real connection: the link, the
 * clock, the channels and the realtime client are the product's, only the server is not. `vi.mock` of `lib/supabase`
 * goes to `supabaseMock`, of `lib/readWriter` to `writeRead`, both in the test file (they are hoisted).
 */
export const asked: Array<{ name: string; ids: readonly string[] | null }> = []
export const backend = {
  server: createServer(), log: 0, logged: [] as Array<{ event: string; payload: unknown }>,
  rosters: new Map<string, { v: number; seats: unknown[] }>(),
  /** What every agent runs now. */
  model: 'before',
  /** Answers of my_list wait here until they are let go, while it is an array. */
  held: null as Array<() => void> | null,
  /** Those let go fail (the REST deadline), while this is set. */
  heldFail: false,
  /** The same for my read positions on their way there. */
  heldReads: null as Array<() => void> | null,
  /** People's own rows, as they are read by id; `refuses`: those reads, and the `chats` ones, fail. */
  people: new Map<string, string>(), refuses: false,
  avatars: new Map<string, string>(), peopleGate: null as Promise<void> | null,
  /** People a read by id does not answer for. */
  unread: new Set<string>(),
  /** Which of them are agents of mine. */
  myAgents: new Set<string>(),
  /** Whom my_list answers without. */
  without: new Set<string>(),
  /** What a message's row says otherwise, by its id. */
  said: new Map<string, object>(),
  /** The client has no network: requests fail, and what the server says reaches nobody. */
  offline: false,
  /** These reads are answered with a refusal of the sign-in (401 JWT expired). */
  refusing: new Set<string>(),
}
const EVENTS = `gugu:user:${ME}:events`

/** A message as its conversation's channel carries it. Its event number is its seq: nothing here changes one afterwards. */
const wireRow = (chatId: string, m: { id: string; seq: number; sender: string; whisper: boolean; deleted: boolean }) => ({
  id: m.id, chat_id: chatId, sender_user_id: m.sender, seq: m.seq, ev: m.seq, content: m.id, content_type: 'text', is_whisper: m.whisper,
  created_at: new Date(1_700_000_000_000 + m.seq * 1000).toISOString(), deleted_at: null, reactions: [], deliveries: [], delivery_blocks: [], ...backend.said.get(m.id),
})
/** A whisper between others is only its number. */
function eventsAfter(chatId: string, after: number) {
  return backend.server.chats.get(chatId)!.messages.filter(m => m.seq > after).map(m => m.whisper && m.sender !== ME && !m.call
    ? { event: 'hidden', ev: m.seq, seq: m.seq } : { event: 'message', ev: m.seq, row: wireRow(chatId, m) })
}
function openChat(chatId: string) {
  const rows = eventsAfter(chatId, 0).flatMap(event => event.row ?? []), room = { v: 0 }
  return { ev: backend.server.chats.get(chatId)!.messages.length, latest_seq: backend.server.chats.get(chatId)!.messages.length, view_v: 0, changed: [],
    latest: rows.slice(-30), room: { roster: room, settings: room, tasks: room, announcements: room }, reads: [], people: [] }
}

type Answer = { data: unknown; error: null | { message: string } }
/** Each request tells the link what became of it, as the product's do (authBoundedFetch). */
async function answer(name: string, args: Record<string, unknown>): Promise<Answer> {
  const said = link.request()
  if (backend.refusing.has(name) && !backend.offline) {
    asked.push({ name, ids: (args.p_chat_ids as string[] | undefined) ?? null })
    said('answered')
    return { data: null, error: { message: 'JWT expired' } }
  }
  const answered = await answerOf(name, args)
  said(backend.offline ? 'failed' : 'served')
  return answered
}
async function answerOf(name: string, args: Record<string, unknown>): Promise<Answer> {
  asked.push({ name, ids: (args.p_chat_ids ?? args.p_agent_user_ids) as string[] | undefined ?? (args.p_chat_id ? [args.p_chat_id as string] : null) })
  if (backend.offline) return { data: null, error: { message: 'Failed to fetch' } }
  const { server } = backend
  switch (name) {
    case 'my_list': {
      const mine = server.myList((args.p_chat_ids as string[] | undefined) ?? null)
      const data = { ...mine, people: mine.people.filter(person => !backend.without.has(person.id)), personal_state_observed_revision: String(backend.log) }
      if (backend.held) {
        await new Promise<void>(resolve => backend.held!.push(resolve))
        if (backend.heldFail) return { data: null, error: { message: 'TimeoutError: the request deadline passed' } }
      }
      return { data, error: null }
    }
    case 'list_rosters': return { data: { complete: true, people: [...new Set((args.p_chat_ids as string[]).flatMap(id => backend.rosters.get(id)?.seats.map(seat => (seat as string[])[0]!) ?? []))]
      .map(id => ({ id, type: 'human', display_name: backend.people.get(id) ?? id })), rooms: (args.p_chat_ids as string[]).flatMap((id) => {
      const room = backend.rosters.get(id)
      // Every seat has its join point and read; a fixture that gives fewer has the backfill's (0: there before any message).
      const whole = (seat: unknown[]) => seat.length >= 7 ? seat : [...seat, ...Array(Math.max(0, 5 - seat.length)).fill(null), 0, 0].slice(0, 7)
      return room ? [{ chat_id: id, complete: true, roster_v: room.v, seats: room.seats.map(seat => whole(seat as unknown[])) }] : []
    }) }, error: null }
    case 'is_member': return { data: server.isMember(args.p_chat_id as string), error: null }
    case 'list_topics_of_chat': return { data: server.topics(args.p_source_chat_id as string).map(id => ({ chat_id: id, source_message_id: 'm' })), error: null }
    case 'sync_since': {
      // As the server pages it: at most p_limit rows. A number said without its row (`backend.log` set past `logged`) is a
      // row no reader here reads, as most of the log's are.
      const after = Number(args.p_after_revision), last = Math.min(backend.log, after + Number(args.p_limit))
      const operations = Array.from({ length: Math.max(0, last - after) }, (_, i) => ({
        ...backend.logged[after + i] ?? { event: 'message_created', payload: {} }, revision: String(after + i + 1) }))
      return { data: { operations, has_more: last < backend.log }, error: null }
    }
    case 'get_agent_presence_batch': return { data: { results: Object.fromEntries((args.p_agent_user_ids as string[]).map(id => [id, { status: 'presence', presence: {
      agent_user_id: id, account_status: 'active', updated_at: new Date().toISOString(), desired_status: 'online', device_status: 'online', agent_type: 'codex', model_name: backend.model,
    } }])) }, error: null }
    case 'open_chat': return { data: openChat(args.p_chat_id as string), error: null }
    case 'events_since': return { data: { events: eventsAfter(args.p_chat_id as string, args.p_ev as number), truncated: false }, error: null }
    default: throw new Error(`unexpected request ${name}`)
  }
}

export async function supabaseMock() {
  const { RealtimeClient } = await import('@supabase/supabase-js')
  const { FakeSocket } = await import('../../../../support/realtimeServer')
  const rpc = (name: string, args: Record<string, unknown> = {}) => answer(name, args)
  const refused = { data: null, error: { message: 'no answer' } }
  const from = (table: string) => ({ select: () => ({ eq: () => ({ in: async (_column: string, ids: string[]) => {
    asked.push({ name: table, ids })
    if (backend.refuses) return refused
    return { data: ids.filter(id => { const c = backend.server.chats.get(id); return c && !c.archived && backend.server.readable(id) }).map(id => ({ id })), error: null }
  } }) }) })
  const users = (table: string) => ({ select: () => ({ in: (_column: string, ids: string[]) => ({ abortSignal: async () => {
    asked.push({ name: table, ids })
    // As the server had them when asked; a gate holds back only the answer.
    const answer = backend.refuses ? refused : { data: ids.filter(id => !backend.unread.has(id)).map(id => ({ id, avatar: backend.avatars.get(id), display_name: backend.people.get(id) ?? id, ...(backend.myAgents.has(id) ? { type: 'agent', owner_user_id: ME } : { type: 'human' }),
      bio: null, agent_public: null, desired_status: null, device_id: null, category: null, is_official: null, local_path: null, updated_at: null })), error: null }
    if (backend.peopleGate) await backend.peopleGate
    return answer
  } }) }) })
  return {
    identityDb: { from: users }, chatDb: { rpc, from },
    dataClient: {
      realtime: new RealtimeClient('wss://backend.test/realtime/v1', { params: { apikey: 'anon' }, transport: FakeSocket as never, reconnectAfterMs: () => 2 ** 31 - 1 }),
      schema: () => ({ rpc }),
    },
  }
}

/** The server says it to whoever is joined now. */
export function push(sent: readonly Sent[]): void {
  if (backend.offline) return
  const socket = socketServer.sockets.at(-1)!
  for (const { channel, event, payload } of sent) if (socket.joined(channel)) socket.push(channel, event, payload)
}
/** The newest message of it on its own channel, for who has it open. */
export function pushOpen(chatId: string): void {
  const { event, ...payload } = eventsAfter(chatId, backend.server.chats.get(chatId)!.messages.length - 1)[0]!
  push([{ channel: `chat:${chatId}`, event, payload }])
}
/** A row of the account log, and its number said on the account's own topic. */
export function logs(event: string, payload: unknown): void {
  backend.logged[backend.log] = { event, payload } // row n at n - 1, also after `backend.log` was set past `logged`
  backend.log += 1
  push([{ channel: EVENTS, event: 'im_revision_advanced', payload: { revision: String(backend.log) } }])
}
/** My read position reaches the server, which says it back to all my devices. */
export async function writeRead(target: { kind: string; chatId: string; seq: number }): Promise<void> {
  asked.push({ name: 'read', ids: [target.chatId] })
  if (backend.heldReads) await new Promise<void>(resolve => backend.heldReads!.push(resolve))
  if (!backend.offline) push(backend.server.read(target.chatId, target.seq))
}
export const wait = (ms = 200) => vi.advanceTimersByTimeAsync(ms)
/** How many requests of each kind since the last time this was asked. */
export function counts(): Record<string, number> {
  const all: Record<string, number> = {}
  for (const { name } of asked.splice(0)) all[name] = (all[name] ?? 0) + 1
  return all
}
export function goOffline(): void { backend.offline = true; socketServer.reachable = 'refuses'; socketServer.sockets.at(-1)!.drop() }
export function goOnline(): void { backend.offline = false; socketServer.reachable = 'yes' }

export function resetBackend(): void {
  resetServer()
  asked.length = 0
  Object.assign(backend, { server: createServer(), log: 0, logged: [], rosters: new Map(), model: 'before', people: new Map(), avatars: new Map(), peopleGate: null, unread: new Set(), said: new Map(), myAgents: new Set(), refuses: false, without: new Set(), held: null, heldFail: false, heldReads: null, offline: false, refusing: new Set() })
}

/** Starts the account on this disk, as the app does when it is signed in or started again. */
/** `viewer`: the account it opens the repository for (another sign-in than ME); `alerts`: banners on. */
export async function startAccount(adapter: unknown, options: { atEnd?: (id: string) => boolean; newest?: (id: string) => number; viewer?: string; alerts?: boolean } = {}) {
  const { openImRepository } = await import('../../../../../apps/desktop/src/lib/imRepository')
  const { createAccountList } = await import('../../../../../apps/desktop/src/lib/sync/accountList')
  const { createAccountListeners } = await import('../../../../../apps/desktop/src/lib/account/accountLog')
  const { requests } = await import('../../../../../apps/desktop/src/lib/connection/clock')
  const repository = await openImRepository(options.viewer ?? ME, { adapter: adapter as never })
  const published: ChatItem[][] = [], loads: unknown[] = [], removed: string[] = [], unreadable: string[] = []
  const listeners = createAccountListeners(requests)
  const account = createAccountList({
    repository, listeners, publish: rows => published.push(rows), load: load => loads.push(load),
    removed: id => removed.push(id), unreadable: id => unreadable.push(id), alerts: () => ({ chatMessages: options.alerts ?? false, chatSound: false }),
    atEnd: options.atEnd ?? (() => false), newest: options.newest ?? (() => 0),
  })
  const rows = () => published.at(-1) ?? []
  return {
    account, repository, listeners, published, loads, removed, unreadable, rows,
    row: (id: string) => rows().find(row => row.id === id),
    names: () => rows().map(row => row.id).sort(),
    async stop() { account.stop(); await wait(); await repository.close() },
  }
}
