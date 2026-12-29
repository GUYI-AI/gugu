import { useEffect, useLayoutEffect, useState } from 'react'
import { createSelectStore } from '../selectStore'

/**
 * @@@one-page-wait - A whole-window wait that passes through several stages (switching accounts: its view state, the
 * edition's check of it, the session page) shows one mark: each stage holds it and `PageWait` draws it, over them all, in
 * one place. ❌ A loader of a stage's own: it changes size and place, and starts its animation over, at every hand-over.
 */
export const pageWaitHolders = createSelectStore(0)

export function usePageWaitHold(hold: boolean): void {
  useLayoutEffect(() => {
    if (!hold) return
    pageWaitHolders.set(pageWaitHolders.get() + 1)
    return () => pageWaitHolders.set(pageWaitHolders.get() - 1)
  }, [hold])
}

/** A followed wait that has stood this long gives the window back: what still loads shows its own loader in its place. */
export const PAGE_WAIT_FOLLOW_LIMIT_MS = 10_000

/**
 * A stage mounted while a whole-window wait is up keeps that one up while `waiting`, rather than show a loader of its own
 * (answers whether it does). Only for `PAGE_WAIT_FOLLOW_LIMIT_MS`: what never finishes must not keep the window covered.
 */
export function useFollowPageWait(waiting: boolean): boolean {
  const [follows, setFollows] = useState(() => pageWaitHolders.get() > 0)
  const holds = follows && waiting
  usePageWaitHold(holds)
  useEffect(() => {
    if (!holds) return
    const limit = setTimeout(() => setFollows(false), PAGE_WAIT_FOLLOW_LIMIT_MS)
    return () => clearTimeout(limit)
  }, [holds])
  return holds
}
