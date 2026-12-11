import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createClock } from '../../../../../apps/desktop/src/lib/connection/clock'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** A thing that fails every time it is tried; the times of its tries. */
function failing(clock: ReturnType<typeof createClock>, name = 'list') {
  const at: number[] = [], start = Date.now()
  const run = () => { at.push((Date.now() - start) / 1_000); clock.failed(name, run) }
  run()
  return at
}

it('tries again after 1, 2, 5, 10, 30 s, then every 30 s', () => {
  const at = failing(createClock(() => true))
  vi.advanceTimersByTime(110_000)
  expect(at).toEqual([0, 1, 3, 8, 18, 48, 78, 108])
})

it('one bad key neither holds back nor hurries another', () => {
  const clock = createClock(() => true)
  const bad = failing(clock, 'a')
  vi.advanceTimersByTime(9_000)
  const other = failing(clock, 'b')
  vi.advanceTimersByTime(3_000)
  expect([bad, other]).toEqual([[0, 1, 3, 8], [0, 1, 3]])
})

it('waits while the link is not up, however long; back, it goes at once and starts over', () => {
  let up = true
  const clock = createClock(() => up), at = failing(clock)
  vi.advanceTimersByTime(4_000)
  up = false
  vi.advanceTimersByTime(600_000)
  expect(at).toEqual([0, 1, 3])
  up = true
  clock.wake()
  vi.advanceTimersByTime(3_000)
  expect(at.slice(3)).toEqual([604, 605, 607])
})

it('a second failure before its turn does not move the turn', () => {
  const clock = createClock(() => true), tries = vi.fn()
  clock.failed('x', tries)
  vi.advanceTimersByTime(900)
  clock.failed('x', tries)
  vi.advanceTimersByTime(100)
  expect(tries).toHaveBeenCalledTimes(1)
  clock.done('x')
  clock.failed('y', () => undefined)
  const at = failing(clock, 'y')
  vi.advanceTimersByTime(8_000)
  expect(at).toEqual([0, 1, 3, 8]) // nor does it use up a step
})

it('succeeding starts its key over, and what was given up is not tried', () => {
  const clock = createClock(() => true), tries = vi.fn()
  for (let n = 0; n < 3; n += 1) { clock.failed('x', tries); vi.advanceTimersByTime(30_000) }
  clock.done('x')
  clock.failed('x', tries)
  vi.advanceTimersByTime(1_000)
  expect(tries).toHaveBeenCalledTimes(4)
  clock.failed('x', tries)
  clock.done('x')
  vi.advanceTimersByTime(60_000)
  expect(tries).toHaveBeenCalledTimes(4)
})

it('what is due while the link is not up goes once it is', () => {
  let up = false
  const clock = createClock(() => up), run = vi.fn()
  clock.when('renew', run)
  clock.when('renew', run)
  expect(run).not.toHaveBeenCalled()
  up = true
  clock.wake()
  expect(run).toHaveBeenCalledTimes(1)
  clock.when('renew', run)
  expect(run).toHaveBeenCalledTimes(2)
})
