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

it('a stretch is exactly the turns from its cut up to where it was asked before', async () => {
  for (let seed = 1; seed <= 60; seed += 1) {
    const random = rng(seed)
    const h = host(40 + Math.floor(random() * 200), random, 1 + Math.floor(random() * 30))
    const b = 2 + Math.floor(random() * (h.turns.length - 2))
    const s = Math.floor(random() * b)
    const stretch = await readStretch(h.read, h.turns[b]!.id, h.turns[s]!.id)
    expect(ids(stretch!.turns), `seed ${seed}`).toEqual(ids(h.turns.slice(s, b)))
    expect(stretch!.hasOlder).toBe(s > 0)
  }
})

it('a cut the history does not have makes its stretch the whole rest', async () => {
  const h = host(50, rng(7), 8)
  const stretch = await readStretch(h.read, 't30', 'gone')
  expect(ids(stretch!.turns)).toEqual(ids(h.turns.slice(0, 29)))
  expect(stretch!.hasOlder).toBe(false)
})

it('stretches read at the same time and joined in order are the turns from the last cut up; no more are in flight than the width', async () => {
  for (let seed = 1; seed <= 120; seed += 1) {
    const random = rng(seed * 31)
    const h = host(60 + Math.floor(random() * 400), random, 1 + Math.floor(random() * 40))
    const b = h.turns.length - 1 - Math.floor(random() * 10)
    const target = Math.floor(random() * (b - 1))
    // What a rail knows of the way: some of the turns in between (it leaves out the ones it does not show), and the target.
    const known = h.turns.slice(target + 1, b).filter(() => random() < 0.7).map((one) => one.id).reverse().concat(h.turns[target]!.id)
    const cuts = cutsThrough(known, 1 + Math.floor(random() * 60))
    const width = 1 + Math.floor(random() * 6)
    const landed: string[] = []
    let joinAt = h.turns[b]!.id
    await readBack({ read: h.read, before: h.turns[b]!.id, cuts, width, land: (stretch) => {
      // Each stretch ends where the one before it began.
      expect(stretch.turns.at(-1)?.id, `seed ${seed}`).toBe(h.turns[h.turns.findIndex((one) => one.id === joinAt) - 1]!.id)
      landed.unshift(...ids(stretch.turns))
      joinAt = stretch.turns[0]!.id
      return true
    } })
    expect(landed, `seed ${seed}`).toEqual(ids(h.turns.slice(target, b)))
    expect(h.most()).toBeLessThanOrEqual(width)
    // The same turns a reader going page by page holds, less what its last page brought beyond the target.
    const sequential = pageByPage(h.page, h.turns[b]!.id, h.turns[target]!.id)
    expect(landed).toEqual(sequential.held.slice(sequential.held.indexOf(h.turns[target]!.id)))
    // The price: at most one page more per cut than going page by page.
    expect(h.log.length, `seed ${seed}`).toBeLessThanOrEqual(sequential.pages + cuts.length)
  }
})

it('cuts stale or out of order never land a turn out of place: the join ends where one does not fit', async () => {
  const h = host(120, rng(3), 10)
  const landed: string[] = []
  let joinAt = 't100'
  // t40 was cut before t70 (out of order): the first stretch runs from t40 up, the second finds no t70 below t40.
  await readBack({ read: h.read, before: 't100', cuts: ['t40', 't70', 't10'], width: 3, land: (stretch) => {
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
  await readBack({ read: h.read, before: 't300', cuts: ['t250', 't200', 't150', 't100', 't50'], width: 2, land: () => { lands += 1; return false } })
  expect(lands).toBe(1)
  const asked = h.log.length
  await new Promise((resolve) => setTimeout(resolve, 5))
  // No page is asked for after the join ended: the stretch in flight stops at the page it was on, the rest never start.
  expect(h.log.length).toBe(asked)
  await expect(readBack({ read: async () => { throw new Error('line down') }, before: 't9', cuts: ['t5', 't1'], width: 2, land: () => true })).rejects.toThrow('line down')
})

it('cuts are one every so many known turns, and the turn to reach', () => {
  const known = Array.from({ length: 10 }, (_, at) => `k${at}`)
  expect(cutsThrough(known, 4)).toEqual(['k3', 'k7', 'k9'])
  expect(cutsThrough(known, 5)).toEqual(['k4', 'k9'])
  expect(cutsThrough(known, 50)).toEqual(['k9'])
  expect(cutsThrough([], 4)).toEqual([])
})
