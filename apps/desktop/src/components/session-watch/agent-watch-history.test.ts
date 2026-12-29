import { expect, it } from 'vitest'
import { applyTimelineResult, emptyAgentWatchTimeline, prependOlder } from './agent-watch-store'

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
