// A reader of another machine's timeline asks for pages folded and reads a held turn back whole when a row of it comes
// on screen from behind a fold (`folded-pages`). A host that does not know `lean` sends whole pages: nothing is read again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { createHeldTurnReader, withWholeTurns, type WholePages } from '../../../../apps/desktop/src/components/session-watch/folded-pages'

const cursor = { epoch: 'e', seq: 1 }
const turn = (id: string, held: boolean): TranscriptTurn => ({
  id, role: 'assistant', startedAt: 1, outcome: null, itemIds: ['a'],
  items: [{ kind: 'execute-tool-call', id: 'a', seq: 1, toolCallId: 'a', title: 'cat', status: 'done', ...(held ? { held: true } : { outputText: 'whole' }) }],
} as unknown as TranscriptTurn)

function reader(shown: TranscriptTurn[], machine: TranscriptTurn[]) {
  let turns = shown
  const pages: WholePages = {
    snapshot: vi.fn(async (limit: number) => ({ cursor, turns: machine.slice(-limit) })),
    older: vi.fn(async (before: string, limit: number) => {
      const at = machine.findIndex((t) => t.id === before)
      return { epoch: cursor.epoch, turns: machine.slice(Math.max(0, at - limit), at) }
    }),
  }
  const failed = vi.fn()
  const fill = createHeldTurnReader({ pages, scope: () => ({ run: 1, epoch: cursor.epoch, closed: false }), turns: () => turns, land: (whole) => { turns = withWholeTurns(turns, whole) }, failed })
  return { fill, pages, failed, turns: () => turns, push: (next: TranscriptTurn[]) => { turns = next } }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('folded pages: a held turn is read whole once its row comes out from behind a fold', () => {
  it('reads each held turn shown, together, and puts it in place (the newest from the newest page, others before the next)', async () => {
    const machine = [turn('t1', false), turn('t2', false), turn('t3', false)]
    const r = reader([turn('t1', true), turn('t2', false), turn('t3', true)], machine)
    r.fill('t1:a'); r.fill('t3:a'); r.fill('t1:a')
    await vi.advanceTimersByTimeAsync(30)
    expect(r.pages.older).toHaveBeenCalledTimes(1)
    expect(r.pages.older).toHaveBeenCalledWith('t2', 1)
    expect(r.pages.snapshot).toHaveBeenCalledWith(1)
    expect(r.turns().map((t) => (t.items[0] as { outputText?: string }).outputText)).toEqual(['whole', 'whole', 'whole'])
    r.fill('t1:a')
    await vi.advanceTimersByTimeAsync(30)
    expect(r.pages.older).toHaveBeenCalledTimes(1)
  })

  it('a whole page (a host that does not know `lean`) holds nothing back: no row reads again', async () => {
    const shown = [turn('t1', false), turn('t2', false)]
    const r = reader(shown, shown)
    r.fill('t1:a'); r.fill('t2:a')
    await vi.advanceTimersByTimeAsync(30)
    expect(r.pages.older).not.toHaveBeenCalled()
    expect(r.pages.snapshot).not.toHaveBeenCalled()
  })

  it('a failed read is reported and can be asked for again', async () => {
    const r = reader([turn('t1', true)], [turn('t1', false)])
    vi.mocked(r.pages.snapshot).mockRejectedValueOnce(new Error('link down'))
    r.fill('t1:a')
    await vi.advanceTimersByTimeAsync(30)
    expect(r.failed).toHaveBeenCalledWith(new Error('link down'))
    r.fill('t1:a')
    await vi.advanceTimersByTimeAsync(30)
    expect((r.turns()[0]!.items[0] as { outputText?: string }).outputText).toBe('whole')
  })

  it('fills the original stub without dropping a newer step or an updated status', async () => {
    const first = turn('t', true)
    const delayed = Promise.withResolvers<Awaited<ReturnType<WholePages['snapshot']>>>()
    const r = reader([first], [])
    vi.mocked(r.pages.snapshot).mockReturnValueOnce(delayed.promise)
    r.fill('t:a')
    await vi.advanceTimersByTimeAsync(30)
    const extra = { ...first.items[0]!, id: 'b', seq: 2 }
    const updated = { ...first, endedAt: 250, items: [...first.items, extra] }
    r.push([updated])
    const full = turn('t', false)
    delayed.resolve({ cursor, turns: [full] })
    await vi.advanceTimersByTimeAsync(1)
    expect(r.turns()).toEqual([{ ...updated, items: [...full.items, extra] }])
  })

  it('rejects a delayed read after the same turn id is reissued with new stubs', async () => {
    const r = reader([turn('t', true)], [])
    const delayed = Promise.withResolvers<Awaited<ReturnType<WholePages['snapshot']>>>()
    vi.mocked(r.pages.snapshot).mockReturnValueOnce(delayed.promise)
    r.fill('t:a')
    await vi.advanceTimersByTimeAsync(30)
    const fresh = turn('t', true)
    r.push([fresh])
    delayed.resolve({ cursor, turns: [turn('t', false)] })
    await vi.advanceTimersByTimeAsync(1)
    expect(r.turns()[0]).toBe(fresh)
  })
})

it('preserves a changed same-id item and ordering while filling its unchanged held sibling', async () => {
  const first = turn('t', true)
  const b = { ...first.items[0]!, id: 'b', seq: 2 }
  const c = { ...first.items[0]!, id: 'c', seq: 3 }
  const initial = { ...first, items: [...first.items, b, c] }
  const r = reader([initial], [])
  const old = Promise.withResolvers<Awaited<ReturnType<WholePages['snapshot']>>>()
  vi.mocked(r.pages.snapshot).mockReturnValueOnce(old.promise)
  r.fill('t:a')
  await vi.advanceTimersByTimeAsync(30)
  const full = turn('t', false)
  const revised = { ...full.items[0]!, title: 'revised' } as TranscriptTurn['items'][number]
  const next = { ...first, endedAt: 250, items: [b, revised] }
  r.push([next])
  const fullB = { ...full.items[0]!, id: 'b', seq: 2 }
  old.resolve({ cursor, turns: [{ ...full, items: [...full.items, fullB, { ...fullB, id: 'c', seq: 3 }] }] })
  await vi.advanceTimersByTimeAsync(1)
  expect(r.turns()).toEqual([{ ...next, items: [fullB, revised] }])
  expect(r.turns()[0]!.items[1]).toBe(revised)
})

it('does not let an earlier failed sibling unlock the still unresolved newest read', async () => {
  const first = turn('one', true), last = turn('two', true)
  const r = reader([first, last], [turn('one', false), turn('two', false)])
  const current = Promise.withResolvers<Awaited<ReturnType<WholePages['snapshot']>>>()
  vi.mocked(r.pages.snapshot).mockReturnValueOnce(current.promise)
  vi.mocked(r.pages.older).mockRejectedValueOnce(new Error('older failed'))
  r.fill('one:a')
  r.fill('two:a')
  await vi.advanceTimersByTimeAsync(31)
  r.fill('two:a')
  await vi.advanceTimersByTimeAsync(31)
  expect(r.pages.snapshot).toHaveBeenCalledTimes(1)
  current.resolve({ cursor, turns: [turn('two', false)] })
  await vi.advanceTimersByTimeAsync(31)
  expect(r.failed).toHaveBeenCalledTimes(1)
  expect(r.turns()[1]).toEqual(turn('two', false))
})
it('drops an obsolete failure once a whole push has replaced the last requested stub', async () => {
  const r = reader([turn('t', true)], [])
  const old = Promise.withResolvers<Awaited<ReturnType<WholePages['snapshot']>>>()
  vi.mocked(r.pages.snapshot).mockReturnValueOnce(old.promise)
  r.fill('t:a')
  await vi.advanceTimersByTimeAsync(30)
  expect(r.pages.snapshot).toHaveBeenCalledTimes(1)
  const pushed = turn('t', false)
  r.push([pushed])
  old.reject(new Error('superseded'))
  await vi.advanceTimersByTimeAsync(1)
  expect(r.turns()[0]).toBe(pushed)
  expect(r.failed).not.toHaveBeenCalled()
})

it('leaves a retained stub alone when the current start has changed during the read', async () => {
  const first = turn('t', true)
  const r = reader([first], [])
  const old = Promise.withResolvers<Awaited<ReturnType<WholePages['snapshot']>>>()
  vi.mocked(r.pages.snapshot).mockReturnValueOnce(old.promise)
  r.fill('t:a')
  await vi.advanceTimersByTimeAsync(30)
  expect(r.pages.snapshot).toHaveBeenCalledTimes(1)
  const current = { ...first, startedAt: 2, items: [...first.items] }
  r.push([current])
  old.resolve({ cursor, turns: [turn('t', false)] })
  await vi.advanceTimersByTimeAsync(1)
  expect(r.turns()[0]).toBe(current)
  expect(r.failed).not.toHaveBeenCalled()
})

it('reads a new start on the second signal even when the previous read still owns the same stub', async () => {
  const first = turn('t', true)
  const fresh = { ...turn('t', false), startedAt: 2 }
  const r = reader([first], [fresh])
  const old = Promise.withResolvers<Awaited<ReturnType<WholePages['snapshot']>>>()
  vi.mocked(r.pages.snapshot).mockReturnValueOnce(old.promise)
  r.fill('t:a')
  await vi.advanceTimersByTimeAsync(30)
  r.push([{ ...first, startedAt: 2, items: [...first.items] }])
  r.fill('t:a')
  await vi.advanceTimersByTimeAsync(30)
  const callsBeforeOldCompletion = vi.mocked(r.pages.snapshot).mock.calls.length
  const before = r.turns()[0]
  old.reject(new Error('old start'))
  await vi.advanceTimersByTimeAsync(1)
  expect(callsBeforeOldCompletion).toBe(2)
  expect(before).toEqual(fresh)
  expect(r.turns()[0]).toBe(before)
  expect(r.failed).not.toHaveBeenCalled()
})

it('groups 200 adjacent turns even when notified backwards and limits one expansion to four outstanding pages', async () => {
  const machine = Array.from({ length: 200 }, (_, i) => turn('turn:' + i, false))
  const r = reader(machine.map(t => turn(t.id, true)), machine)
  let active = 0, peak = 0
  const older = r.pages.older
  r.pages.older = vi.fn(async (before, limit) => {
    peak = Math.max(peak, ++active)
    await new Promise(resolve => setTimeout(resolve, 10))
    active--
    return older(before, limit)
  })
  for (const t of [...machine].reverse()) {
    r.fill(t.id + ':a')
    r.fill(t.id + ':b')
  }
  await vi.advanceTimersByTimeAsync(100)
  expect(peak).toBe(4)
  expect(older).toHaveBeenCalledTimes(12)
  expect(r.pages.snapshot).toHaveBeenCalledWith(8)
  expect(r.turns()).toEqual(machine)
})

it('continues from the suffix when a host trims the page to its byte budget', async () => {
  const machine = ['one', 'two', 'three'].map(id => turn(id, false))
  const r = reader(machine.map(t => turn(t.id, true)), machine)
  vi.mocked(r.pages.snapshot).mockResolvedValueOnce({ cursor, turns: machine.slice(-1) })
  for (const t of machine) r.fill(t.id + ':a')
  await vi.advanceTimersByTimeAsync(31)
  expect(r.pages.snapshot).toHaveBeenCalledWith(3)
  expect(r.pages.older).toHaveBeenCalledWith('three', 2)
  expect(r.turns()).toEqual(machine)
})

it('never reads across a hidden gap or accepts a page from another epoch', async () => {
  const machine = ['one', 'two', 'three', 'four'].map(id => turn(id, false))
  const shown = machine.map(t => turn(t.id, true))
  const r = reader(shown, machine)
  vi.mocked(r.pages.snapshot).mockResolvedValueOnce({ cursor: { ...cursor, epoch: 'new' }, turns: machine.slice(2) })
  r.fill('one:a'); r.fill('three:a'); r.fill('four:a')
  await vi.advanceTimersByTimeAsync(31)
  expect(r.pages.older).toHaveBeenCalledExactlyOnceWith('two', 1)
  expect(r.pages.snapshot).toHaveBeenCalledExactlyOnceWith(2)
  expect(r.turns()).toEqual([machine[0], ...shown.slice(1)])
})

it('uses the matching suffix when the host has appended another turn before the snapshot', async () => {
  const machine = ['one', 'two', 'three', 'four'].map(id => turn(id, false))
  const shown = machine.slice(0, 3).map(t => turn(t.id, true))
  const r = reader(shown, machine)
  for (const t of shown) r.fill(t.id + ':a')
  await vi.advanceTimersByTimeAsync(31)
  expect(r.pages.snapshot).toHaveBeenCalledExactlyOnceWith(3)
  expect(r.pages.older).toHaveBeenCalledExactlyOnceWith('two', 1)
  expect(r.turns()).toEqual(machine.slice(0, 3))
})

it('bounds a shifted one-turn snapshot and stops if the older page still misses', async () => {
  const machine = ['one', 'two', 'three'].map(id => turn(id, false))
  const r = reader([turn('one', true)], machine)
  r.fill('one:a')
  await vi.advanceTimersByTimeAsync(31)
  expect(r.pages.older).toHaveBeenCalledExactlyOnceWith('three', 1)
  expect(r.failed).toHaveBeenCalledTimes(1)
  expect(r.turns()).toEqual([turn('one', true)])
  r.push([turn('two', true)])
  r.fill('two:a')
  await vi.advanceTimersByTimeAsync(31)
  expect(r.turns()).toEqual([machine[1]])
})

it('drops queued signals on a run change even if the turn id is reused', async () => {
  let run = 1
  const shown = [turn('one', true)]
  const pages = { snapshot: vi.fn(async () => ({ cursor, turns: [turn('one', false)] })), older: vi.fn() }
  const land = vi.fn()
  const fill = createHeldTurnReader({ scope: () => ({ run, epoch: 'e', closed: false }),
    pages, turns: () => shown, land, failed: vi.fn() })
  fill('one:a')
  run++
  await vi.advanceTimersByTimeAsync(31)
  expect(pages.snapshot).not.toHaveBeenCalled()
  expect(land).not.toHaveBeenCalled()
  fill('one:a')
  await vi.advanceTimersByTimeAsync(31)
  expect(land).toHaveBeenCalledTimes(1)
})
