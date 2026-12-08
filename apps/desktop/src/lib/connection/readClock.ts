// @@@read-clock — the one retry clock of a kind of read (sync refactor SPEC §2.3). One clock per key: a by-id read (an
// open conversation, an agent's presence) has one per id, so one bad key holds back no other key and no newly joined one.
//
// - A failed read goes on its key's clock: 1 / 2 / 5 / 10 / 30 s, then 30 s.
// - While the link is down a due retry waits (nothing goes into a dead link); the next return runs it.
// - A push that names a key on its clock does not read it (`waiting`) and does not clear the clock.
// - Only a return clears clocks (`back`): the channel that feeds these reads stood again, or the link came back. A cleared
//   clock that was waiting runs its read now.
// - A read that answers clears its own key (`answered`). An answer that says "no" (not found, not viewable) is an answer.
import { linkUp } from './connectionOwner'

const DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 30_000]

export type ReadClock<Key> = {
  failed(key: Key): void
  answered(key: Key): void
  waiting(key: Key): boolean
  back(): void
  forget(key: Key): void
  stop(): void
}

export function createReadClock<Key>(read: (key: Key) => void): ReadClock<Key> {
  const clocks = new Map<Key, { attempt: number; timer: ReturnType<typeof setTimeout> | null; due: boolean }>()
  const run = (key: Key) => { clocks.delete(key); read(key) }
  return {
    failed(key) {
      const clock = clocks.get(key) ?? { attempt: 0, timer: null, due: false }
      if (clock.timer || clock.due) return
      const delay = DELAYS_MS[Math.min(clock.attempt, DELAYS_MS.length - 1)]
      clock.attempt += 1
      clock.timer = setTimeout(() => {
        clock.timer = null
        if (!linkUp()) { clock.due = true; return }
        clock.due = false
        read(key)
      }, delay)
      clocks.set(key, clock)
    },
    answered(key) {
      const clock = clocks.get(key)
      if (clock?.timer) clearTimeout(clock.timer)
      clocks.delete(key)
    },
    waiting(key) {
      const clock = clocks.get(key)
      return !!clock && (clock.timer !== null || clock.due)
    },
    back() {
      for (const [key, clock] of [...clocks]) {
        if (clock.timer) clearTimeout(clock.timer)
        run(key)
      }
    },
    forget(key) {
      const clock = clocks.get(key)
      if (clock?.timer) clearTimeout(clock.timer)
      clocks.delete(key)
    },
    stop() {
      for (const clock of clocks.values()) if (clock.timer) clearTimeout(clock.timer)
      clocks.clear()
    },
  }
}
