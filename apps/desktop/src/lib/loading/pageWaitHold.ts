import { useLayoutEffect } from 'react'
import { createSelectStore } from '../selectStore'

/**
 * @@@one-page-wait - A whole-window wait that passes through several stages (switching accounts: its view state, the
 * edition's check of it, the session page) shows one mark: each stage holds it and `PageWait` draws it, over them all, in
 * one place. ❌ A loader of a stage's own: it changes size and place, and starts its animation over, at every hand-over.
 */
export const pageWaitHolders = createSelectStore(0)

/** A wait is on screen: a stage that follows it holds it until it has drawn, rather than show a loader of its own. */
export const pageWaitShown = (): boolean => pageWaitHolders.get() > 0

export function usePageWaitHold(hold: boolean): void {
  useLayoutEffect(() => {
    if (!hold) return
    pageWaitHolders.set(pageWaitHolders.get() + 1)
    return () => pageWaitHolders.set(pageWaitHolders.get() - 1)
  }, [hold])
}
