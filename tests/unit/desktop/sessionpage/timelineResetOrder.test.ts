// A reader can hold two answers to one loss of continuity: the reset its subscribe was answered with, and the reset a
// catch-up asked after it was answered with. They cross the line independently, so the older can arrive last.
import { expect, it } from 'vitest'
import type { TimelineAfterResult } from '@gugu/session-core/session-record/contract'
import { applyTimelineResult, emptyAgentWatchTimeline } from '@/components/session-watch/agent-watch-store'

const turn = (id: string, seq: number) => ({ id, seq, initiator: 'user' as const, items: [] })
const reset = (epoch: string, seq: number, turns: ReturnType<typeof turn>[]): TimelineAfterResult =>
  ({ ok: false, reset: 'source_replaced', snapshot: { cursor: { epoch, seq }, turns, settlements: [], hasOlder: false } })

it('a reset snapshot from before the cursor held, of the same epoch, does not put the timeline back', () => {
  const held = applyTimelineResult({ ...emptyAgentWatchTimeline(), cursor: { epoch: 'e1', seq: 9 } }, reset('e2', 2, [turn('a', 1), turn('b', 2)]))
  expect(held.turns.map((one) => one.id)).toEqual(['a', 'b'])
  // What the host held one change earlier, sent first and arrived last.
  expect(applyTimelineResult(held, reset('e2', 1, [turn('a', 1)]))).toBe(held)
})

it('a reset snapshot of the same epoch at or after the cursor held, or of another epoch, replaces the timeline', () => {
  const held = applyTimelineResult(emptyAgentWatchTimeline(), reset('e2', 2, [turn('a', 1), turn('b', 2)]))
  expect(applyTimelineResult(held, reset('e2', 3, [turn('c', 3)])).turns.map((one) => one.id)).toEqual(['c'])
  expect(applyTimelineResult(held, reset('e3', 1, [turn('z', 1)])).cursor).toEqual({ epoch: 'e3', seq: 1 })
})
