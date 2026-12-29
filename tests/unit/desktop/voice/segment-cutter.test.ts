import { expect, it } from 'vitest'
import { SegmentCutter } from '../../../../apps/desktop/src/lib/voice/segment-cutter'

const at = (decibels: number) => 10 ** (decibels / 10)
/** Feeds 100 ms frames, each a level in dB, and returns the frames a segment ended on. */
function cuts(levels: number[], stalled = false) {
  const cutter = new SegmentCutter()
  return levels.flatMap((level, index) => {
    if (!cutter.add(at(level), stalled)) return []
    cutter.restart()
    return [index + 1]
  })
}
const talk = (frames: number, level = -20) => Array.from({ length: frames }, (_, i) => level + (i % 3))
const gap = (level: number) => [level, level]

it('ends at a clear pause, but not before six seconds', () => {
  expect(cuts([...talk(30), ...gap(-50), ...talk(28), ...gap(-50), ...talk(10)])).toEqual([62])
})
it('accepts a shallower dip only as the segment grows', () => {
  expect(cuts([...talk(62), ...gap(-34), ...talk(20)])).toEqual([])
  expect(cuts([...talk(110), ...gap(-34), ...talk(5)])).toEqual([112])
})
it('cuts over constant noise at its quietest moment, and at 20 seconds without one', () => {
  expect(cuts([...talk(160), ...gap(-24), ...talk(10)])).toEqual([161])
  const rising = Array.from({ length: 210 }, (_, i) => -20 + i / 100)
  expect(cuts(rising)).toEqual([200])
})
it('ends a stalled segment early, still at a quiet moment', () => {
  expect(cuts([...talk(30), ...gap(-50), ...talk(18), ...gap(-33), ...talk(5)], true)).toEqual([52])
})
