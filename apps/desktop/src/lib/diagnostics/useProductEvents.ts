import { useCallback, useEffect, useRef, useState } from 'react'
import { createStepTracker, reportProductEvent, startClock } from './productEvents'

/** Follows the step a guided flow shows; null while it shows none. The flow says how it ends (`end`). */
export function useStepTracker(flow: string, step: string | null) {
  const [tracker] = useState(() => createStepTracker(flow))
  useEffect(() => { if (step) tracker.at(step) }, [tracker, step])
  return tracker
}

/**
 * One result per sign-in attempt: `failure` names why it failed (null while it has not), the returned function says it
 * succeeded, and an attempt that ends without either was cancelled. `engine` is null for a sign-in on another machine.
 */
export function useSignInResult(engine: string | null, attempt: number, failure: string | null): () => void {
  const open = useRef<(() => number) | null>(null)
  const tell = useCallback((result: 'ok' | 'failed' | 'cancelled', reason?: string) => {
    const elapsed = open.current
    open.current = null
    if (engine && elapsed) reportProductEvent({ event: 'engine_sign_in', engine, result, ...(reason ? { reason } : {}), duration_ms: elapsed() })
  }, [engine])
  useEffect(() => {
    open.current = startClock()
    return () => tell('cancelled')
  }, [attempt, tell])
  useEffect(() => { if (failure) tell('failed', failure) }, [failure, tell])
  return useCallback(() => tell('ok'), [tell])
}
