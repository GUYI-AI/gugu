import { createElement, use, type ComponentType } from 'react'

/**
 * @@@sync-once-loaded - A view whose code is split off and loaded on demand, renderable synchronously once its module is in.
 * `React.lazy` suspends on its first render even when the module has already arrived, and React then holds the content back
 * for up to 300 ms after committing the fallback: a blank page on the first open (mac1: 270 ms of the 400 ms to a first
 * terminal; a phone's new-agent page: ~430 ms blank between the list and the page). Once loaded this renders
 * synchronously, so `ensure` ahead of time (prewarming) removes the wait rather than only the download.
 * A failed load is not swallowed: `ensure` rejects, and the next render loads again and throws to its error boundary.
 */
export function loadedView<P extends object>(load: () => Promise<ComponentType<P>>) {
  let Loaded: ComponentType<P> | null = null
  let loading: Promise<void> | null = null
  const ensure = () => (loading ??= load().then(
    (view) => { Loaded = view },
    (error: unknown) => { loading = null; throw error },
  ))
  function View(props: P) {
    if (!Loaded) use(ensure())
    return Loaded && createElement(Loaded, props)
  }
  return { View, ensure }
}
