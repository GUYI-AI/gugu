// @vitest-environment jsdom
// @@@one-list-writer — a change I make before the server says it, against a read that was already in flight (sent before
// my change, answered after it). Each step the list shows is recorded: a "flash" is a step that shows the old value again.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import type { AccountImRepository } from '@/lib/imRepository'
import { createChatListProjectionLedger, useChatProjectionBinding } from '@/store/chatListProjection'
import { createChatList } from '@/store/chatListState'
import { advanceReadWatermark, type PatchChat } from '@/store/chatRealtimeMutations'
import { chat, createReactHarness } from '../../../support/testHarness'

const fixture = vi.hoisted(() => ({ stored: [] as Array<{ changed: string[]; deleted: string[] }>, seat: null as null | Promise<{ data: unknown; error: null }> }))
vi.mock('@/lib/chatSnapshotPublication', () => ({ publishChatSnapshot: vi.fn(async () => {}), readDurableList: () => null }))
vi.mock('@/lib/onScreenChat', () => ({ isChatOnScreen: () => false }))
vi.mock('@/lib/readWriter', () => ({ writeRead: vi.fn(async () => {}), cloudReadTarget: vi.fn(() => ({})) }))
vi.mock('@/lib/supabase', () => {
  const chain: Record<string, unknown> = {}
  for (const name of ['from', 'update', 'eq', 'select']) chain[name] = () => chain
  chain.single = () => fixture.seat
  return { chatDb: chain }
})
const { writeSeatSettings } = await import('@/lib/seatSettings')

function repository(): AccountImRepository {
  return {
    accountId: 'me',
    snapshot() { throw new Error('not read here') },
    async transaction(mutate) {
      const changed: string[] = [], deleted: string[] = []
      const result = await mutate({ putChat: (id: string) => { changed.push(id) }, delete: (_store: string, key: string[]) => { deleted.push(key[1]!) } } as never)
      fixture.stored.push({ changed, deleted })
      return result
    },
    async putIdentities() {},
    subscribe() { return () => {} },
    async reset() {},
    close() {},
  }
}

describe('a change of mine against a read already in flight', () => {
  let harness: ReturnType<typeof createReactHarness>
  beforeEach(() => { harness = createReactHarness(); fixture.stored = [] })
  afterEach(() => harness.cleanup())

  async function mount(server: ChatItem) {
    const repo = repository()
    const repositoryRef = { current: repo as AccountImRepository | null }
    const list = createChatList(repositoryRef)
    list.writer.paint([server])
    const shown: ChatItem[][] = []
    list.subscribe(() => shown.push(list.ref.current))
    let binding: ReturnType<typeof useChatProjectionBinding> | undefined
    const deps: Parameters<typeof useChatProjectionBinding>[0] = {
      ledger: createChatListProjectionLedger(), repositoryRef, getRepository: async () => repo, chatsRef: list.ref,
      activeChatIdRef: { current: null }, requestSeqRef: { current: 0 }, notifications: { chatMessages: false, sound: false },
      canAcknowledge: () => true, visibleSeqOf: () => 0, list: list.writer, setChatsLoad: vi.fn(), onActiveRevoked: vi.fn(),
    }
    function Shell() { binding = useChatProjectionBinding(deps); return null }
    await harness.render(<Shell />)
    // The read in flight answers now with the row as the server had it before my change.
    const inFlight = (row: ChatItem | null = server) => binding!.publish(row ? [row] : [], [], { requestSeq: ++deps.requestSeqRef.current, notify: false, preserveMissingActive: false })
    const row = () => list.ref.current.find(item => item.id === server.id)
    return { list, shown, inFlight, row }
  }

  it('a: my read holds over the older read (read version and cursor): 0 flashes', async () => {
    const server = chat({ id: 'g', kind: 'group', peer_user_id: null, last_read_seq: 2, next_message_seq: 10, read_state_version: 3,
      first_unread: { message_id: 'm3', seq: 3 }, calls: 1, first_call: { message_id: 'm3', seq: 3 } })
    const { list, shown, inFlight, row } = await mount(server)
    const patchChat: PatchChat = (chatId, partial) => list.writer.patch({ kind: 'row', chatId, partial })
    advanceReadWatermark(list.ref.current, 'g', 9, patchChat)
    await inFlight()
    expect(row()).toMatchObject({ last_read_seq: 9, read_state_version: 4, first_unread: null, calls: 0 })
    expect(shown.filter(rows => rows.find(item => item.id === 'g')!.last_read_seq < 9).length).toBe(0)
  })

  it('c: my pin holds over the older read (settings version): 0 flashes, and the commit takes the server version', async () => {
    const server = chat({ id: 'g', kind: 'group', peer_user_id: null, is_pinned: false, settings_version: 4 })
    const { list, shown, inFlight, row } = await mount(server)
    let answer!: (value: { data: unknown; error: null }) => void
    fixture.seat = new Promise(resolve => { answer = resolve })
    const write = writeSeatSettings(list.ref, list.writer.patch, 'g', 'me', { is_pinned: true })
    await inFlight()
    expect(row()).toMatchObject({ is_pinned: true, settings_version: 5 })
    answer({ data: { settings_version: 5 }, error: null }); await write
    await inFlight()
    expect(row()).toMatchObject({ is_pinned: true })
    expect(shown.slice(1).filter(rows => rows.find(item => item.id === 'g')!.is_pinned !== true).length).toBe(0)
  })

  it('c: a rejected pin is undone only while the row still holds it: a newer row from another device stays', async () => {
    const server = chat({ id: 'g', kind: 'group', peer_user_id: null, is_pinned: false, settings_version: 4 })
    const { list, inFlight, row } = await mount(server)
    let answer!: (value: { data: unknown; error: { message: string } }) => void
    fixture.seat = new Promise(resolve => { answer = resolve }) as never
    const write = writeSeatSettings(list.ref, list.writer.patch, 'g', 'me', { is_pinned: true })
    await inFlight({ ...server, is_pinned: true, settings_version: 7 })
    answer({ data: null, error: { message: 'denied' } })
    await expect(write).rejects.toThrow('denied')
    expect(row()).toMatchObject({ is_pinned: true, settings_version: 7 })
  })

  it('b: my sent message\'s preview holds over the older read (next_message_seq), and gives way to a row that reaches it', async () => {
    const server = chat({ id: 'g', kind: 'group', peer_user_id: null, next_message_seq: 7, last_message_preview: 'before' })
    const { list, shown, inFlight, row } = await mount(server)
    list.writer.patch({ kind: 'row', chatId: 'g', partial: { next_message_seq: 8, last_message_preview: 'mine' } })
    await inFlight()
    expect(row()).toMatchObject({ next_message_seq: 8, last_message_preview: 'mine' })
    expect(shown.filter(rows => rows.find(item => item.id === 'g')!.last_message_preview === 'before').length).toBe(0)
    await inFlight({ ...server, next_message_seq: 8, last_message_preview: 'mine (server)' })
    expect(row()?.last_message_preview).toBe('mine (server)')
  })

  it('d (known): my group alias has no version, so the older read shows the old name once, until the alias event lands', async () => {
    const server = chat({ id: 'g', kind: 'group', peer_user_id: null, alias: 'old' })
    const { list, shown, inFlight, row } = await mount(server)
    list.writer.patch({ kind: 'row', chatId: 'g', partial: { alias: 'new' } })
    await inFlight()
    expect(row()?.alias).toBe('old')
    // The account log's alias event is the server's value as of its revision: the projection republishes the row with it.
    await inFlight({ ...server, alias: 'new' })
    expect(row()?.alias).toBe('new')
    expect(shown.map(rows => rows[0]?.alias)).toEqual(['new', 'old', 'new'])
  })

  it('g (known): a removed conversation listed by the older read comes back until its gone event lands', async () => {
    const server = chat({ id: 'g', kind: 'group', peer_user_id: null })
    const { list, shown, inFlight } = await mount(server)
    list.writer.patch({ kind: 'remove', chatId: 'g' })
    await vi.waitFor(() => expect(fixture.stored).toContainEqual({ changed: [], deleted: ['g'] }))
    await inFlight()
    expect(list.ref.current.map(item => item.id)).toEqual(['g'])
    // The gone event makes the line a tombstone: the next publication no longer lists it.
    await inFlight(null)
    expect(shown.map(rows => rows.length)).toEqual([0, 1, 0])
  })

  it('an optimistic row is shown and never stored; a patched row is stored at once', async () => {
    const { list } = await mount(chat({ id: 'g', kind: 'group', peer_user_id: null }))
    list.writer.patch({ kind: 'add', row: chat({ id: 'new', kind: 'group', peer_user_id: null }) })
    list.writer.patch({ kind: 'row', chatId: 'g', partial: { alias: 'x' } })
    expect(list.ref.current.map(item => item.id)).toEqual(['new', 'g'])
    await vi.waitFor(() => expect(fixture.stored).toEqual([{ changed: ['g'], deleted: [] }]))
  })
})

describe('the list has one writer', () => {
  const root = resolve(process.cwd(), 'apps/desktop/src')
  const files: string[] = []
  const walk = (dir: string) => { for (const name of readdirSync(dir)) { const path = join(dir, name); if (statSync(path).isDirectory()) walk(path); else if (/\.tsx?$/.test(name)) files.push(path) } }
  walk(root)

  it('nothing in the app sets the list but the list writer', () => {
    const setters = files.filter(path => /\bsetChats\b|useChatListState|replaceChatRows\(/.test(readFileSync(path, 'utf8')))
    expect(setters).toEqual([])
    const constructed = files.filter(path => /\bcreateChatList\(/.test(readFileSync(path, 'utf8'))).map(path => path.slice(root.length + 1))
    expect(constructed).toEqual(['store/chatListState.ts'])
  })

  // The projection's rows hold server values only; my patches live in the list. So no surface, badge or notification may
  // read a row from the projection: its rows reach them only through a publication (merged with my patches there).
  it('the projection\'s rows reach every reader only through a publication', () => {
    const readers = files.flatMap(path => readFileSync(path, 'utf8').split('\n').flatMap((line) =>
      /\bowner\.current\(\)|\bprojection\.current\(\)/.test(line) ? [`${path.slice(root.length + 1)}:${line.trim()}`] : []))
    expect(readers).toEqual(['store/chatListProjection.ts:?? binding.owner.current()'])
    const source = readFileSync(join(root, 'store/chatListProjection.ts'), 'utf8')
    expect(source).toMatch(/\?\? binding\.owner\.current\(\)\n\s+if \(ownerRef\.current !== binding\) return\n\s+await publish\(rows,/)
  })
})
