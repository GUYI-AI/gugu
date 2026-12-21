import type { ProductEvent } from '../../../shared/product-events'

/** Main decides whether anything is kept or sent (build, account, "Help improve Gugu"); without a desktop host this does nothing. */
export function reportProductEvent(event: ProductEvent): void {
  window.electronAPI?.eventSend('product-event:report', event)
}

/** Called as an agent is being created: main tells how its first turn ends. */
export function awaitFirstTurn(sessionId: string): void {
  window.electronAPI?.eventSend('product-event:await-first-turn', sessionId)
}

/** Milliseconds since this call, for an event's `duration_ms`. */
export function startClock(now: () => number = () => performance.now()): () => number {
  const from = now()
  return () => now() - from
}

/**
 * Where a person is in a guided flow. The caller names the step it shows and nothing else: steps can be added, removed or
 * renamed without touching this. Moving to a step seen before the current one is `back`. A step someone quit on
 * keeps its `entered` with nothing after it.
 */
export function createStepTracker(flow: string, report: (event: ProductEvent) => void = reportProductEvent) {
  const seen: string[] = []
  let current: { step: string; elapsed: () => number } | null = null
  const leave = (action: 'completed' | 'back' | 'skipped') => {
    if (current) report({ event: 'onboarding_step', flow, step: current.step, action, duration_ms: current.elapsed() })
    current = null
  }
  return {
    at(step: string) {
      if (current?.step === step) return
      const [from, to] = [seen.indexOf(current?.step ?? ''), seen.indexOf(step)]
      leave(to >= 0 && to < from ? 'back' : 'completed')
      if (to < 0) seen.push(step)
      current = { step, elapsed: startClock() }
      report({ event: 'onboarding_step', flow, step, action: 'entered' })
    },
    end: leave,
  }
}
