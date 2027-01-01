import { flushSync } from 'react-dom'

let running: ViewTransition | undefined

/** Drop stale page snapshots; their queued update callbacks still need intent guards. */
export function skipMobileTransition() {
  running?.skipTransition()
}

/** Animate the existing page; content commits without waiting for data or the animation. */
export function navigateMobile(update: () => void, direction: 'push' | 'pop' | 'replace', creatingAgent = false) {
  if (!document.startViewTransition || !document.querySelector('[data-mobile-tab-pager]')
    || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    update()
    return
  }
  skipMobileTransition()
  const root = document.documentElement
  root.dataset.mobileDirection = direction
  root.toggleAttribute('data-creating-agent', creatingAgent)
  delete root.dataset.mobileArrived
  // data-mobile-arrived marks the destination capture: what is named only under it (the phone tab bar, tokens.css)
  // takes part in the transition where it arrives and never where it leaves.
  const transition: ViewTransition = document.startViewTransition(() => {
    flushSync(update)
    // A skipped transition still runs its update: it must not mark the capture of the one that replaced it.
    if (running === transition) root.dataset.mobileArrived = ''
  })
  running = transition
  void transition.finished.finally(() => {
    if (running !== transition) return
    running = undefined
    root.removeAttribute('data-creating-agent')
    delete root.dataset.mobileDirection
    delete root.dataset.mobileArrived
  })
}
