// @@@read-clock — the one retry clock of a kind of read (sync refactor SPEC §2.3). One clock per key: a by-id read (an
// open conversation, an agent's presence) has one per id, so one bad key holds back no other key and no newly joined one.
//
// - A failed read goes on its key's clock: 1 / 2 / 5 / 10 / 30 s, then 30 s (a clock may be given its own steps: the
//   socket's stop at 10 s, connectionSignals.ts).
// - While the link is down a due retry waits (nothing goes into a dead link); the next return runs it. (The socket's own
//   clock runs while the link is unknown, the socket being one of the ways the link is found: connectionSignals.ts.)
// - A push that names a key on its clock does not read it (`waiting`) and does not clear the clock.
// - Only a return clears clocks (`back`): the channel that feeds these reads stood again, or the link came back. A cleared
//   clock that was waiting runs its read now.
// - A read that answers clears its own key (`answered`). An answer that says "no" (not found, not viewable) is an answer.
import { linkUp } from './connectionOwner'

const DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 30_000]

/** The clock's delay before retry number `failures` (1-based), for a retry the reader's library times (react-query). */
export function retryDelayMs(failures: number): number {
  return DELAYS_MS[Math.min(Math.max(failures, 1) - 1, DELAYS_MS.length - 1)]
}

export type ReadClock<Key> = {
  failed(key: Key): void
  answered(key: Key): void
  waiting(key: Key): boolean
  back(): void
  forget(key: Key): void
  stop(): void
}

/** `runs`: whether a due retry may go now (default: the link is up); one that may not waits for `back`. */
export function createReadClock<Key>(read: (key: Key) => void, runs: () => boolean = linkUp, delays: readonly number[] = DELAYS_MS): ReadClock<Key> {
  type Tick = { keys: Set<Key>; timer: ReturnType<typeof setTimeout> }
  const clocks = new Map<Key, { attempt: number; timer: Tick | null; due: boolean }>()
  // Keys that failed together (one batched read) retry together: one timer fires them all in one task, so the reader
  // batches them again. A timer per key fired them in separate tasks: N agents' failed presence batch came back as N reads.
  const forming = new Map<number, Tick>()
  const run = (key: Key) => { clocks.delete(key); read(key) }
  const untick = (key: Key, tick: Tick) => {
    tick.keys.delete(key)
    if (tick.keys.size > 0) return
    clearTimeout(tick.timer)
    for (const [delay, each] of forming) if (each === tick) forming.delete(delay)
  }
  return {
    failed(key) {
      const clock = clocks.get(key) ?? { attempt: 0, timer: null, due: false }
      if (clock.timer || clock.due) return
      const delay = delays[Math.min(clock.attempt, delays.length - 1)]!
      clock.attempt += 1
      let tick = forming.get(delay)
      if (!tick) {
        const keys = new Set<Key>()
        const formed: Tick = tick = { keys, timer: setTimeout(() => {
          if (forming.get(delay) === formed) forming.delete(delay)
          const up = runs()
          for (const each of keys) {
            const c = clocks.get(each)
            if (!c) continue
            c.timer = null
            if (!up) { c.due = true; continue }
            c.due = false
            read(each)
          }
        }, delay) }
        forming.set(delay, tick)
        queueMicrotask(() => forming.delete(delay))
      }
      tick.keys.add(key)
      clock.timer = tick
      clocks.set(key, clock)
    },
    answered(key) {
      const clock = clocks.get(key)
      if (clock?.timer) untick(key, clock.timer)
      clocks.delete(key)
    },
    waiting(key) {
      const clock = clocks.get(key)
      return !!clock && (clock.timer !== null || clock.due)
    },
    back() {
      for (const [key, clock] of [...clocks]) {
        if (clock.timer) untick(key, clock.timer)
        run(key)
      }
    },
    forget(key) {
      const clock = clocks.get(key)
      if (clock?.timer) untick(key, clock.timer)
      clocks.delete(key)
    },
    stop() {
      for (const [key, clock] of clocks) if (clock.timer) untick(key, clock.timer)
      clocks.clear()
    },
  }
}
