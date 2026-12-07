// Reading a history back to a far turn as stretches read at the same time gives what a reader going page by page
// holds (`read-back`): for any history, any page sizes the host chooses, any cuts, any order the answers come in.
import { expect, it } from 'vitest'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import type { TimelineOlderResult } from '@gugu/session-core/session-record/contract'
import { cutsThrough, readBack, readStretch } from '@/components/session-watch/read-back'

function rng(seed: number) {
  let a = seed >>> 0
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}
const turn = (n: number) => ({ id: `t${n}`, seq: n, items: [] } as unknown as TranscriptTurn)

/** A host holding t1…tN. A page ends where the host says: at most `limit` turns, fewer where a turn is large. */
function host(count: number, random: () => number, limit: number) {
  const turns = Array.from({ length: count }, (_, at) => turn(at + 1))
  const heavy = new Set(turns.filter(() => random() < 0.15).map((one) => one.id))
  const log: string[] = []
  let inFlight = 0, most = 0
  const page = (before: string): TimelineOlderResult => {
    const end = turns.findIndex((one) => one.id === before)
    if (end < 0) return { epoch: 'e', turns: [], hasOlder: false }
    let from = end
    for (let room = limit; from > 0 && room > 0; from -= 1) room -= heavy.has(turns[from - 1]!.id) ? Math.ceil(limit / 2) : 1
    // A page never comes empty while something is older.
    if (from === end && end > 0) from = end - 1
    return { epoch: 'e', turns: turns.slice(from, end), hasOlder: from > 0 }
  }
  const read = async (before: string) => {
    log.push(before)
    most = Math.max(most, ++inFlight)
    // Answers come back in any order.
    for (let waits = Math.floor(random() * 6); waits > 0; waits -= 1) await Promise.resolve()
    inFlight -= 1
    return page(before)
  }
  return { turns, page, read, log, most: () => most }
}

/** What a reader going page by page from `before` holds once it has `until`, and how many pages it read. */
function pageByPage(page: (before: string) => TimelineOlderResult, before: string, until: string): { held: string[]; pages: number } {
  const held: string[] = []
  for (let from = before, pages = 1; ; pages += 1) {
    const next = page(from)
    held.unshift(...next.turns.map((one) => one.id))
    if (held.includes(until) || !next.hasOlder || !next.turns.length) return { held, pages }
    from = next.turns[0]!.id
  }
}
const ids = (turns: readonly TranscriptTurn[]) => turns.map((one) => one.id)
const is = (id: string) => (one: TranscriptTurn) => one.id === id

it('a stretch is exactly the turns from its cut up to where it was asked before', async () => {
  for (let seed = 1; seed <= 60; seed += 1) {
    const random = rng(seed)
    const h = host(40 + Math.floor(random() * 200), random, 1 + Math.floor(random() * 30))
    const b = 2 + Math.floor(random() * (h.turns.length - 2))
    const s = Math.floor(random() * b)
    const stretch = await readStretch(h.read, h.turns[b]!.id, is(h.turns[s]!.id))
    expect(ids(stretch!.turns), `seed ${seed}`).toEqual(ids(h.turns.slice(s, b)))
    expect(stretch!.hasOlder).toBe(s > 0)
  }
})

it('a cut the history does not have makes its stretch the whole rest', async () => {
  const h = host(50, rng(7), 8)
  const stretch = await readStretch(h.read, 't30', is('gone'))
  expect(ids(stretch!.turns)).toEqual(ids(h.turns.slice(0, 29)))
  expect(stretch!.hasOlder).toBe(false)
})

it('stretches read at the same time and joined in order are the turns from the target up; no more are in flight than the width', async () => {
  for (let seed = 1; seed <= 120; seed += 1) {
    const random = rng(seed * 31)
    const h = host(60 + Math.floor(random() * 400), random, 1 + Math.floor(random() * 40))
    const b = h.turns.length - 1 - Math.floor(random() * 10)
    const target = Math.floor(random() * (b - 1))
    // What a rail knows of the way: some of the turns in between (it leaves out the ones it does not show). One time
    // in three it does not know the target, and then it gives all it has, the turns below the target too.
    const outlined = (from: number) => h.turns.slice(from, b).filter(() => random() < 0.7).map((one) => one.id).reverse()
    const through = random() < 0.33 ? outlined(0).filter((id) => id !== h.turns[target]!.id) : outlined(target + 1)
    const every = 1 + Math.floor(random() * 60)
    const width = 1 + Math.floor(random() * 6)
    const landed: string[] = []
    let joinAt = h.turns[b]!.id
    await readBack({ read: h.read, before: h.turns[b]!.id, to: { through, reach: is(h.turns[target]!.id) }, every, width, piece: Infinity, land: (stretch) => {
      // Each stretch ends where the one before it began.
      expect(stretch.turns.at(-1)?.id, `seed ${seed}`).toBe(h.turns[h.turns.findIndex((one) => one.id === joinAt) - 1]!.id)
      landed.unshift(...ids(stretch.turns))
      joinAt = stretch.turns[0]!.id
      return true
    } })
    // Everything from the target up, and nothing landed from beyond the stretch that held it.
    const from = h.turns.findIndex((one) => one.id === landed[0])
    expect(landed, `seed ${seed}`).toEqual(ids(h.turns.slice(from, b)))
    expect(from, `seed ${seed}`).toBeLessThanOrEqual(target)
    const below = through.map((id) => h.turns.findIndex((one) => one.id === id)).filter((at) => at < target)
    expect(from, `seed ${seed}`).toBeGreaterThanOrEqual(Math.min(target, ...below.slice(0, every)))
    expect(h.most()).toBeLessThanOrEqual(width)
  }
})

it('with nothing known of the way it is one stretch, the pages one after another; with nothing to reach, the page before', async () => {
  for (let seed = 1; seed <= 40; seed += 1) {
    const random = rng(seed * 17)
    const h = host(60 + Math.floor(random() * 300), random, 1 + Math.floor(random() * 40))
    const b = h.turns.length - 1
    const target = Math.floor(random() * (b - 1))
    const landed: TranscriptTurn[][] = []
    await readBack({ read: h.read, before: h.turns[b]!.id, to: { through: [], reach: is(h.turns[target]!.id) }, every: 300, width: 6, piece: Infinity, land: (stretch) => { landed.push(stretch.turns); return true } })
    const sequential = pageByPage(h.page, h.turns[b]!.id, h.turns[target]!.id)
    expect(landed.map(ids), `seed ${seed}`).toEqual([sequential.held.slice(sequential.held.indexOf(h.turns[target]!.id))])
    expect(h.log.length, `seed ${seed}`).toBe(sequential.pages)
    expect(h.most()).toBe(1)
    const page: TranscriptTurn[][] = []
    await readBack({ read: h.read, before: h.turns[b]!.id, every: 300, width: 6, piece: Infinity, land: (stretch) => { page.push(stretch.turns); return true } })
    expect(page.map(ids)).toEqual([ids(h.page(h.turns[b]!.id).turns)])
    expect(h.log.length).toBe(sequential.pages + 1)
  }
})

it('a stretch lands a piece at a time, newest first, and only the oldest piece says whether more is older', async () => {
  const h = host(100, rng(9), 10)
  const landed: TimelineOlderResult[] = []
  await readBack({ read: h.read, before: 't90', to: { through: ['t60'], reach: is('t20') }, every: 300, width: 6, piece: 25, land: async (piece) => { landed.push(piece); return true } })
  expect(landed.map((piece) => `${piece.turns[0]!.id}-${piece.turns.at(-1)!.id}:${piece.hasOlder}`)).toEqual(['t65-t89:true', 't60-t64:true', 't35-t59:true', 't20-t34:true'])
  // A piece that does not join ends it there.
  let lands = 0
  await readBack({ read: h.read, before: 't90', to: { through: [], reach: is('t20') }, every: 300, width: 6, piece: 25, land: () => { lands += 1; return lands < 2 } })
  expect(lands).toBe(2)
})

it('a turn that is nowhere is read for up to the top, once', async () => {
  const h = host(120, rng(5), 10)
  const landed: string[] = []
  await readBack({ read: h.read, before: 't100', to: { through: ['t80', 't50', 't20'], reach: is('gone') }, every: 1, width: 3, piece: Infinity, land: (stretch) => { landed.unshift(...ids(stretch.turns)); return true } })
  expect(landed).toEqual(ids(h.turns.slice(0, 99)))
})

it('cuts stale or out of order never land a turn out of place: the join ends where one does not fit', async () => {
  const h = host(120, rng(3), 10)
  const landed: string[] = []
  let joinAt = 't100'
  // t40 was cut before t70 (out of order): the first stretch runs from t40 up, the second finds no t70 below t40.
  await readBack({ read: h.read, before: 't100', to: { through: ['t40', 't70'], reach: is('t10') }, every: 1, width: 3, piece: Infinity, land: (stretch) => {
    if (stretch.turns.at(-1)?.id !== h.turns[h.turns.findIndex((one) => one.id === joinAt) - 1]?.id) return false
    landed.unshift(...ids(stretch.turns))
    joinAt = stretch.turns[0]!.id
    return true
  } })
  expect(landed).toEqual(ids(h.turns.slice(0, 99)))
})

it('stops reading when a stretch does not join, and a failed read is the read back\'s failure', async () => {
  const h = host(300, rng(11), 10)
  let lands = 0
  await readBack({ read: h.read, before: 't300', to: { through: ['t250', 't200', 't150', 't100'], reach: is('t50') }, every: 1, width: 2, piece: Infinity, land: () => { lands += 1; return false } })
  expect(lands).toBe(1)
  const asked = h.log.length
  await new Promise((resolve) => setTimeout(resolve, 5))
  // No page is asked for after the join ended: the stretch in flight stops at the page it was on, the rest never start.
  expect(h.log.length).toBe(asked)
  await expect(readBack({ read: async () => { throw new Error('line down') }, before: 't9', to: { through: ['t5'], reach: is('t1') }, every: 1, width: 2, piece: Infinity, land: () => true })).rejects.toThrow('line down')
})

it('cuts are one every so many known turns, and the last of them', () => {
  const known = Array.from({ length: 10 }, (_, at) => `k${at}`)
  expect(cutsThrough(known, 4)).toEqual(['k3', 'k7', 'k9'])
  expect(cutsThrough(known, 5)).toEqual(['k4', 'k9'])
  expect(cutsThrough(known, 50)).toEqual(['k9'])
  expect(cutsThrough([], 4)).toEqual([])
})
