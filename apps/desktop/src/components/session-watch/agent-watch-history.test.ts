import { expect, it } from 'vitest'
import { applyBatch, applyTimelineResult, emptyAgentWatchTimeline, prependOlder } from './agent-watch-store'

const cursor = { epoch: 'record', seq: 4 }
const turn = (seq: number) => ({ id: String(seq), seq, initiator: 'user' as const, items: [] })
const tail = { cursor, turns: [turn(2), turn(3)], hasOlder: true, settlements: [] }
const reset = { ok: false as const, reset: 'gap_too_large' as const, snapshot: tail }
const subscribed = applyTimelineResult(emptyAgentWatchTimeline(), reset)
const older = { epoch: cursor.epoch, turns: [turn(1)], hasOlder: false }
const paged = prependOlder(subscribed, older)

it('keeps a page loaded between subscription and catch-up resets at one cursor', () => {
  expect(applyTimelineResult(paged, reset)).toEqual(paged)
  const partial = prependOlder(subscribed, { ...older, hasOlder: true })
  expect(applyTimelineResult(partial, reset)).toEqual(partial)
  const lost = prependOlder(subscribed, { ...older, olderLost: true })
  expect(applyTimelineResult(lost, reset)).toEqual(lost)
})

it('takes the authoritative tail and live fields along with the retained prefix', () => {
  const snapshot = { ...tail, turns: [turn(2), { ...turn(3), endedAt: 30 }], nativePublicationFailures: ['failed'] }
  const next = applyTimelineResult(paged, { ...reset, snapshot })
  expect(next.turns).toEqual([turn(1), ...snapshot.turns])
  expect(next.nativePublicationFailures).toEqual(['failed'])
  expect(next.hasOlder).toBe(false)
})

it('replaces the window when the cursor, suffix or history boundary differs', () => {
  for (const snapshot of [
    { ...tail, cursor: { ...cursor, epoch: 'reopened' } },
    { ...tail, cursor: { ...cursor, seq: cursor.seq + 1 } },
    { ...tail, turns: [turn(2), turn(4)] },
    { ...tail, turns: [{ ...turn(2), seq: 0 }, turn(3)] },
    { ...tail, turns: [] },
    { ...tail, hasOlder: false },
    { ...tail, olderLost: true as const },
  ]) {
    const next = applyTimelineResult(paged, { ...reset, snapshot })
    expect(next.turns).toEqual(snapshot.turns)
    expect(next.hasOlder).toBe(snapshot.hasOlder)
  }
})

const waiting = (id: number, seq: number) => ({
  ...turn(id), seq,
  items: [{ kind: 'message' as const, role: 'user' as const, id: 'item-' + id, seq: 0, text: 'waiting' }],
})
const move = (id: number, seq: number) => ({ ...turn(id), seq, itemIds: ['item-' + id], items: [] })
const windowed = { ...subscribed, turns: [waiting(2, 2), waiting(3, 3)] }
const delta = { from: cursor.seq, cursor: { ...cursor, seq: cursor.seq + 1 }, removedTurnIds: [], settlements: [] }

it('compares unloaded inputs to the moved window and keeps older paging contiguous', () => {
  const added = { ...turn(1), id: 'journal', itemIds: [] }
  const next = applyBatch(windowed, { ...delta, turns: [added, move(1, 2), move(2, 3), move(3, 4)] })
  expect(next.needsSnapshot).toBeNull()
  expect(next.cursor).toEqual(delta.cursor)
  expect(next.turns).toEqual([waiting(2, 3), waiting(3, 4)])
  const all = prependOlder(next, { ...older, turns: [{ ...turn(1), id: 'journal' }, waiting(1, 2)] })
  expect(all.turns.map(t => t.id)).toEqual(['journal', '1', '2', '3'])
})

it('keeps complete turns after the last unavailable input regardless of patch order', () => {
  const added = { ...turn(3), id: 'journal', itemIds: [] }
  const next = applyBatch(windowed, {
    ...delta, turns: [move(1, 2), move(2, 4), move(0, 1), added, move(3, 5)],
  })
  expect(next.needsSnapshot).toBeNull()
  expect(next.turns.map(t => t.id)).toEqual(['journal', '2', '3'])
})

it('still asks for a snapshot when an incomplete patch cannot be placed strictly before the held window', () => {
  const moves = [move(2, 3), move(3, 4)]
  for (const patch of [move(1, 3), move(1, 5), { ...move(2, 1), itemIds: ['unseen'] }]) {
    expect(applyBatch(windowed, { ...delta, turns: [patch, ...moves] }).needsSnapshot).toBe('gap')
  }
  expect(applyBatch({ ...windowed, hasOlder: false }, { ...delta, turns: [move(1, 1)] }).needsSnapshot).toBe('gap')
  expect(applyBatch(windowed, { ...delta, removedTurnIds: ['2', '3'], turns: [move(1, 1)] }).needsSnapshot).toBe('gap')
})

it('keeps a later full revision of the journal turn behind an unloaded waiting input', () => {
  const journal = { ...turn(1), id: 'journal', itemIds: [] }
  const next = applyBatch(windowed, { ...delta, turns: [journal, move(1, 2), move(2, 3), move(3, 4)] })
  const revision = { ...journal, endedAt: 30 }
  const updated = applyBatch(next, {
    ...delta, from: next.cursor!.seq, cursor: { ...cursor, seq: next.cursor!.seq + 1 }, turns: [revision],
  })
  expect(updated.needsSnapshot).toBeNull()
  expect(updated.turns).toEqual([waiting(2, 3), waiting(3, 4)])
  const all = prependOlder(updated, { ...older, turns: [{ ...turn(1), id: 'journal', endedAt: 30 }, waiting(1, 2)] })
  expect(all.turns.map(t => t.id)).toEqual(['journal', '1', '2', '3'])
  expect(all.turns[0]?.endedAt).toBe(30)
})
