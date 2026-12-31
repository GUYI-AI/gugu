let requested = 0

/** Ask the next limits section that appears to scroll itself into view. */
export function requestLimitsReveal(): void {
  requested = Date.now()
}

/** One-shot, and stale after a few seconds so a later visit to the page is left where it opens. */
export function takeLimitsReveal(): boolean {
  const fresh = Date.now() - requested < 10_000
  requested = 0
  return fresh
}
