import { link } from './link'
import { tellEach } from './tellEach'

/**
 * @@@retry-clock - the one retry clock (SPEC 2.3), by key: what failed is tried again after 1 / 2 / 5 / 10 / 30 s, then
 * every 30 s. A key is one thing that can fail on its own (the whole list, one conversation, the socket), so a bad one
 * holds back no other. A key starts over only when it succeeds (`done`) or when the link came back (`wake`); a push, or a
 * channel standing again, does neither.
 */
export const READ_STEPS_MS: readonly number[] = [1_000, 2_000, 5_000, 10_000, 30_000]

export type Clock = ReturnType<typeof createClock>

/** `mayRun`: whether a try that is due may go now. One that may not waits for `wake`. */
export function createClock(mayRun: () => boolean, steps: readonly number[] = READ_STEPS_MS) {
  /** `run` null: its last try is out. */
  type Key = { failures: number; run: (() => void) | null; timer: ReturnType<typeof setTimeout> | undefined }
  const keys = new Map<string, Key>()
  const fire = (key: Key): void => {
    const { run } = key
    if (!run || !mayRun()) return
    key.run = null
    run()
  }
  const drop = (name: string): void => { clearTimeout(keys.get(name)?.timer); keys.delete(name) }
  return {
    /** It failed: `run` tries again when its turn comes, in `most` at the latest. Failing again before that does not move the turn. */
    failed(name: string, run: () => void, most = Infinity): void {
      const key = keys.get(name) ?? { failures: 0, run: null, timer: undefined }
      keys.set(name, key)
      const waiting = key.run !== null
      key.run = run
      if (waiting) return
      const step = Math.min(steps[Math.min(key.failures, steps.length - 1)]!, most)
      key.failures += 1
      key.timer = setTimeout(() => fire(key), step)
    },
    /** Its turn, not a retry: goes now if it may, otherwise when the link is back. */
    when(name: string, run: () => void): void {
      if (mayRun()) { run(); return }
      drop(name)
      keys.set(name, { failures: 0, run, timer: undefined })
    },
    /** It succeeded, or nobody wants it any more. */
    done: drop,
    waiting: (name: string): boolean => !!keys.get(name)?.run,
    /** The link came back: everything starts over, and what waited goes now. */
    wake(): void {
      const waited = [...keys.values()]
      keys.clear()
      for (const key of waited) clearTimeout(key.timer)
      tellEach(waited, key => key.run?.())
    },
    clear(): void { for (const name of [...keys.keys()]) drop(name) },
  }
}

/** The clock of everything that is read from, or written to, the backend. */
export const requests: Clock = createClock(() => link.state() === 'up' && !link.writing())
link.onReadAgain(requests.wake)
