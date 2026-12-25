import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAccountUnread } from '../../../../apps/desktop/electron/server/account-unread'
import { rowOf } from '../../../../apps/desktop/src/lib/sync/listView'
import { badgeOf } from '@gugu/core/shared/chat-list/attention'
import { emptyConversation, withRow } from '@gugu/core/shared/chat-list/conversation'
import { readListRow } from '@gugu/core/shared/chat-list/wire'
import { applyConversationHides, liveConversationHides, type LocalConversationHides } from '@gugu/core/shared/ui/chatModels'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { createServer, ME, type Sent } from '../lib/sync/server'

type Server = ReturnType<typeof createServer>

/** The page's count over the same server: its rows (listView rowOf), this device's hides applied, the tray sum. */
function pageCount(server: Server, hides: LocalConversationHides): number {
  const rows = (server.myList(null).rows as unknown[]).map(raw => {
    const row = readListRow(raw, 'my_list')
    return rowOf(withRow(emptyConversation(row.id), row, 1, 1, ME), () => null, new Map())
  }).filter((row): row is ChatItem => row !== null)
  return badgeOf(applyConversationHides(rows, liveConversationHides(rows, hides)))
}

/** The account process's follower on a model server: what it reads, what it hears, what it says. */
function follow(server: Server, options: { hides?: () => LocalConversationHides; fail?: () => boolean } = {}) {
  const reads: (readonly string[] | null)[] = [], reports: number[] = [], failures: unknown[] = []
  let groups: ReadonlySet<string> = new Set()
  let gate: Promise<void> | null = null
  const unread = createAccountUnread({
    viewerId: ME,
    myList: async (ids) => {
      reads.push(ids ?? null)
      if (gate) await gate
      if (options.fail?.()) throw new Error('my_list failed')
      return server.myList(ids ?? null)
    },
    hides: options.hides ?? (() => ({})),
    report: count => reports.push(count),
    failed: error => failures.push(error),
    // A newly followed group's channel joins (account-unread-host follow → onJoined).
    groups: now => { const added = [...now].filter(group => !groups.has(group)); groups = now; for (const group of added) queueMicrotask(() => unread.headJoined(group)) },
  })
  /** What the server said, heard where the process hears it (only the channels it follows). */
  const hear = (sent: Sent[]) => {
    for (const { channel, payload } of sent) {
      if (channel === `user:${ME}`) unread.event(payload)
      else {
        const group = /^chat:(.+):head$/.exec(channel)?.[1]
        if (group && groups.has(group)) unread.headEvent(group, payload)
      }
    }
  }
  return {
    unread, reads, reports, failures, hear, groups: () => groups,
    hold() { let open!: () => void; gate = new Promise(resolve => { open = resolve }); return () => { gate = null; open() } },
  }
}

const settle = async () => { await vi.advanceTimersByTimeAsync(10_000) }

describe('account unread (the account process badge)', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('reads the whole list when its channel is joined and says the count', async () => {
    const server = createServer()
    server.add('d1', 'dm'); server.add('g1', 'group')
    server.message('d1', 'peer', false); server.message('g1', 'peer', true)
    const f = follow(server)
    f.unread.joined()
    await settle()
    // The whole list, then the group its head channel was joined for.
    expect(f.reads).toEqual([null, ['g1']])
    expect(f.reports).toEqual([pageCount(server, {})])
    expect(f.reports.at(-1)).toBe(2)
  })

  it('reads again only the conversations events name, merged into one read', async () => {
    const server = createServer()
    server.add('d1', 'dm'); server.add('d2', 'dm')
    const f = follow(server)
    f.unread.joined(); await settle()
    f.hear(server.message('d1', 'peer', false))
    f.hear(server.message('d2', 'peer', false))
    await settle()
    expect(f.reads).toEqual([null, ['d1', 'd2']])
    expect(f.reports.at(-1)).toBe(2)
  })

  it('asks by id in several reads when more are named than one answers', async () => {
    const server = createServer()
    const ids = Array.from({ length: 201 }, (_, i) => `d${i}`)
    for (const id of ids) server.add(id, 'dm')
    const f = follow(server)
    f.unread.joined(); await settle()
    for (const id of ids) f.hear(server.message(id, 'peer', false))
    await settle()
    expect(f.reads.slice(1).map(read => read?.length)).toEqual([200, 1])
    expect(f.reports.at(-1)).toBe(pageCount(server, {}))
    expect(f.failures).toEqual([])
  })

  it('reads what was said during a read after it, so nothing between subscribing and the answer is lost', async () => {
    const server = createServer()
    server.add('d1', 'dm')
    const f = follow(server)
    const open = f.hold()
    f.unread.joined()
    await vi.advanceTimersByTimeAsync(0)
    // Said after the whole read was asked and before it answered (the answer below does include it, but the
    // follower cannot know that; the next event is not in the answer at all).
    const late = server.message('d1', 'peer', false)
    f.hear(late)
    open(); await settle()
    expect(f.reads).toEqual([null, ['d1']])
    expect(f.reports.at(-1)).toBe(pageCount(server, {}))
  })

  it('drops a conversation that is asked for and no longer listed', async () => {
    const server = createServer()
    server.add('g1', 'group')
    server.message('g1', 'peer', true)
    const f = follow(server)
    f.unread.joined(); await settle()
    expect(f.reports.at(-1)).toBe(1)
    f.hear(server.leave('g1', 'left'))
    await settle()
    expect(f.reports.at(-1)).toBe(0)
    expect(f.groups().size).toBe(0)
  })

  it('hears a group call on the group head channel, which is the only place it is said', async () => {
    const server = createServer()
    server.add('g1', 'group'); server.add('t1', 'topic', 'g1')
    const f = follow(server)
    f.unread.joined(); await settle()
    expect([...f.groups()]).toEqual(['g1'])
    const sent = server.message('g1', 'peer', true)
    expect(sent.every(s => s.channel !== `user:${ME}`)).toBe(true)
    f.hear(sent)
    f.hear(server.message('t1', 'peer', true))
    await settle()
    expect(f.reads.at(-1)).toEqual(['g1', 't1'])
    expect(f.reports.at(-1)).toBe(2)
    expect(f.reports.at(-1)).toBe(pageCount(server, {}))
  })

  it('reads a group and its topics again when its head channel is joined again', async () => {
    const server = createServer()
    server.add('g1', 'group'); server.add('t1', 'topic', 'g1')
    const f = follow(server)
    f.unread.joined(); await settle()
    // Said while the channel was down: not heard.
    server.message('t1', 'peer', true)
    f.unread.headJoined('g1')
    await settle()
    expect(f.reads.at(-1)).toEqual(['g1', 't1'])
    expect(f.reports.at(-1)).toBe(1)
  })

  it('counts again when this device hides or shows a conversation', async () => {
    const server = createServer()
    server.add('d1', 'dm')
    server.message('d1', 'peer', false)
    let hides: LocalConversationHides = {}
    const f = follow(server, { hides: () => hides })
    f.unread.joined(); await settle()
    expect(f.reports.at(-1)).toBe(1)
    const shownAt = (server.myList(['d1']).rows[0] as { preview?: { created_at?: string } }).preview?.created_at ?? ''
    hides = { d1: shownAt }
    f.unread.hidesChanged()
    expect(f.reports.at(-1)).toBe(0)
    expect(f.reports.at(-1)).toBe(pageCount(server, hides))
    // Newer activity shows it again, for the page and for the process alike.
    f.hear(server.message('d1', 'peer', false))
    await settle()
    expect(f.reports.at(-1)).toBe(2)
    expect(f.reports.at(-1)).toBe(pageCount(server, hides))
  })

  it('tries a failed read again, backing off, and says it each time', async () => {
    const server = createServer()
    server.add('d1', 'dm'); server.message('d1', 'peer', false)
    let failing = 2
    const f = follow(server, { fail: () => failing-- > 0 })
    f.unread.joined()
    await vi.advanceTimersByTimeAsync(0)
    expect(f.failures).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(4_999)
    expect(f.reads).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(f.reads).toEqual([null, null])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(f.reads).toEqual([null, null, null])
    expect(f.reports).toEqual([1])
  })

  it('never reads on a clock: no event, no read', async () => {
    const server = createServer()
    server.add('d1', 'dm')
    const f = follow(server)
    f.unread.joined(); await settle()
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(f.reads).toEqual([null])
  })

  it('agrees with the page on every step of a long mixed run (reconciliation)', async () => {
    let seed = 7
    const random = () => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed / 2_147_483_648 }
    const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!
    const server = createServer()
    for (const id of ['d1', 'd2', 'd3']) server.add(id, 'dm')
    for (const id of ['g1', 'g2']) server.add(id, 'group')
    server.add('t1', 'topic', 'g1'); server.add('t2', 'topic', 'g2'); server.add('t3', 'topic', 'g1', false)
    let hides: LocalConversationHides = {}
    const f = follow(server, { hides: () => hides })
    f.unread.joined(); await settle()
    const ids = ['d1', 'd2', 'd3', 'g1', 'g2', 't1', 't2', 't3']
    // One random step: a message, a read, a setting, a join or leave, or a local hide or unhide.
    const act = (id: string, roll: number): Sent[] => {
      const c = server.chats.get(id)!
      if (roll < 0.4) return server.message(id, pick(['peer', 'other', ME]), random() < 0.5, random() < 0.1)
      if (roll < 0.55 && c.seat) return server.read(id, c.messages.length - Math.floor(random() * 3))
      if (roll < 0.65 && c.seat) return server.settings(id, { level: pick(['all', 'none']) })
      if (roll < 0.72 && c.kind !== 'topic') return c.seat ? server.leave(id, 'left') : server.join(id)
      if (roll < 0.78 && c.kind === 'topic') return c.seat ? server.leave(id, 'left') : server.join(id)
      if (roll < 0.86) {
        const row = (server.myList([id]).rows as { preview?: { created_at?: string } }[])[0]
        hides = row ? { ...hides, [id]: row.preview?.created_at ?? '' } : hides
        f.unread.hidesChanged()
      } else if (roll < 0.9) { const { [id]: _, ...rest } = hides; hides = rest; f.unread.hidesChanged() }
      return []
    }
    for (let step = 0; step < 300; step++) {
      f.hear(act(pick(ids), random()))
      if (random() < 0.3) {
        await settle()
        expect(f.reports.at(-1), `step ${step}`).toBe(pageCount(server, hides))
      }
    }
    await settle()
    expect(f.reports.at(-1)).toBe(pageCount(server, hides))
    expect(f.failures).toEqual([])
  })
})
