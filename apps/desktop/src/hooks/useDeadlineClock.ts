import { useEffect, useState } from 'react'
import { serverNow } from '@gugu/core/shared/serverClock'

/**
 * Recompute once the deadline has passed; no deadline means no timer. The deadline and the returned `now` are on the
 * server's clock (`@@@server-clock`): the caller counts from a time the backend stamped (an agent's `created_at`).
 *
 * A timer runs on the monotonic clock, `serverNow()` on the wall clock plus an offset that is still being narrowed, so a
 * timer set for "deadline − now" can fire while `serverNow()` is still short of the deadline (the offset moved back, the
 * system clock was slewed or stepped back). It then arms again for what is left, and only lets the caller recompute once
 * the deadline has really passed: a deadline that does not change never gets a second effect run.
 */
export function useDeadlineClock(deadline: number | null): number {
  const [now, setNow] = useState(() => serverNow())
  useEffect(() => {
    if (deadline === null) return
    let timer: number | undefined
    const check = () => {
      const left = deadline - serverNow()
      if (left > 0) timer = window.setTimeout(check, Math.min(left, 0x7fffffff))
      else setNow(serverNow())
    }
    check()
    return () => window.clearTimeout(timer)
  }, [deadline])
  return now
}
