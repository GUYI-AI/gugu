import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// @@@read-clock: one clock per key; waits while the link is down; only a return clears it.
const link = vi.hoisted(() => ({ up: true }))
vi.mock('../../../../apps/desktop/src/lib/connection/connectionOwner', () => ({ linkUp: () => link.up }))
import { createReadClock } from '../../../../apps/desktop/src/lib/connection/readClock'

beforeEach(() => { vi.useFakeTimers(); link.up = true })
afterEach(() => { vi.useRealTimers() })

it('retries a failed key at 1, 2, 5 s; another key keeps its own clock', () => {
  const read = vi.fn()
  const clock = createReadClock<string>(read)
  clock.failed('a')
  vi.advanceTimersByTime(999); expect(read).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1); expect(read).toHaveBeenLastCalledWith('a')
  clock.failed('a'); clock.failed('b')
  vi.advanceTimersByTime(1_000); expect(read.mock.calls).toEqual([['a'], ['b']])
  vi.advanceTimersByTime(1_000); expect(read.mock.calls).toEqual([['a'], ['b'], ['a']])
  clock.failed('a')
  vi.advanceTimersByTime(4_999); expect(read).toHaveBeenCalledTimes(3)
  vi.advanceTimersByTime(1); expect(read).toHaveBeenCalledTimes(4)
})

it('a push does not read a key on its clock; an answer clears it', () => {
  const clock = createReadClock<string>(vi.fn())
  clock.failed('a')
  expect(clock.waiting('a')).toBe(true)
  expect(clock.waiting('b')).toBe(false)
  clock.answered('a')
  expect(clock.waiting('a')).toBe(false)
})

it('waits while the link is down, and a return runs every waiting key at once with its clock cleared', () => {
  const read = vi.fn()
  const clock = createReadClock<string>(read)
  link.up = false
  clock.failed('a'); clock.failed('b')
  vi.advanceTimersByTime(120_000)
  expect(read).not.toHaveBeenCalled()
  expect(clock.waiting('a')).toBe(true)
  link.up = true
  clock.back()
  expect(read.mock.calls).toEqual([['a'], ['b']])
  // cleared: the next failure starts at 1 s again
  clock.failed('a')
  vi.advanceTimersByTime(1_000)
  expect(read).toHaveBeenCalledTimes(3)
})
