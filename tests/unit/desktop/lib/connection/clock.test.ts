import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createClock, readsMayChange } from '../../../../../apps/desktop/src/lib/connection/clock'
import { createLink } from '../../../../../apps/desktop/src/lib/connection/link'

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

describe('@@@parked: a try whose turn came while it might not run goes once it may, whoever says the link is back (统筹 12-12)', () => {
  it('the condition comes back without a wake: it goes then, and keeps its steps', async () => {
    let up = true
    const said = new Set<() => void>()
    const clock = createClock(() => up, undefined, changed => { said.add(changed) })
    const at = failing(clock)
    vi.advanceTimersByTime(1_500)
    up = false
    vi.advanceTimersByTime(60_000) // its turn at 3 s came and passed
    expect(at).toEqual([0, 1])
    up = true
    for (const changed of said) changed()
    await vi.advanceTimersByTimeAsync(0)
    expect(at).toEqual([0, 1, 61.5])
    await vi.advanceTimersByTimeAsync(5_000) // the next step after it, not a new start
    expect(at).toEqual([0, 1, 61.5, 66.5])
  })

  it('reads: the link up again while the sign-in looks expired (no back is said): what waited goes', async () => {
    const sign = { expired: false }
    const link = createLink({ online: true, expired: () => sign.expired, onCredential: () => {} })
    const back = vi.fn()
    link.onBack(back)
    const clock = createClock(() => link.state() === 'up' && !link.writing(), undefined, readsMayChange(link))
    link.onReadAgain(clock.wake)
    const run = vi.fn()
    link.socketOpened()
    link.socketEnded(true, link.proofs()) // the socket fell: unknown
    clock.failed('roster', run)
    vi.advanceTimersByTime(1_000) // its turn comes while it may not run
    expect(run).not.toHaveBeenCalled()
    sign.expired = true
    link.request()('answered') // up again; back is not said while the sign-in looks expired
    await vi.advanceTimersByTimeAsync(0)
    expect({ back: back.mock.calls.length, run: run.mock.calls.length }).toEqual({ back: 0, run: 1 })
  })

  it('the socket: online again (the OS had said offline) without a back: its try goes', async () => {
    const link = createLink({ online: true, expired: () => true, onCredential: () => {} })
    const back = vi.fn()
    link.onBack(back)
    const clock = createClock(link.online, [1_000, 2_000, 5_000, 10_000], link.onOnline)
    const connect = vi.fn()
    link.os(false)
    clock.failed('socket', connect)
    vi.advanceTimersByTime(60_000)
    expect(connect).not.toHaveBeenCalled()
    link.request()('answered')
    await vi.advanceTimersByTimeAsync(0)
    expect({ back: back.mock.calls.length, connect: connect.mock.calls.length }).toEqual({ back: 0, connect: 1 })
  })

  it('a back still holds the reads for what was written first (@@@writes-first)', async () => {
    const link = createLink({ online: true, expired: () => false, onCredential: () => {} })
    const clock = createClock(() => link.state() === 'up' && !link.writing(), undefined, readsMayChange(link))
    link.onReadAgain(clock.wake)
    let written!: () => void
    link.onBack(() => link.first(new Promise<void>((resolve) => { written = resolve })))
    const run = vi.fn()
    link.socketOpened()
    link.socketEnded(true, link.proofs())
    clock.failed('roster', run)
    vi.advanceTimersByTime(1_000)
    link.request()('answered') // back: the write goes first
    await vi.advanceTimersByTimeAsync(0)
    expect(run).not.toHaveBeenCalled()
    written()
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(1)
  })
})
