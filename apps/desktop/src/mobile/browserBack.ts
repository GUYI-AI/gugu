import { useEffect } from 'react'
import { isSheetOpen, pressBack, subscribeBackLayers } from '@/components/ui/sheetStack'
import { useMobileShell } from '@/hooks/useMobileShell'
import { platform } from '@/platform'

// @@@browser-back - the phone web's browser back is the app's back, as the Android key is (ui/sheetStack.ts). While there is
// something to go back from (a back layer, an open conversation, a pushed page), one history entry of ours is on top: the
// browser taking it presses the app's back once, and it is put back while something is still open. Back at the root by the
// app's own buttons, it is taken off again, so the next browser back leaves gugu as it would have.
// ❌ An entry per page: the app's back already knows its way down (layers, the chat's origin, the pushed page's parent);
// a second record of it in history would drift from it.
const MARK = 'guguBack'
let pageOpen = false
let installed = false
let ours = false
let dropping = false
let pending: ReturnType<typeof setTimeout> | undefined

const canBack = () => pageOpen || isSheetOpen()

// A press of back, or a layer swapped for another, changes state over a few commits: settle once after they ran.
function settle() {
  if (pending !== undefined) return
  pending = setTimeout(() => {
    pending = undefined
    if (!installed || dropping) return
    if (canBack() && !ours) {
      history.pushState({ [MARK]: true }, '')
      ours = true
    } else if (!canBack() && ours) {
      ours = false
      dropping = true
      history.back()
    }
  })
}

function popped(event: PopStateEvent) {
  if (dropping) dropping = false
  else if ((event.state as Record<string, unknown> | null)?.[MARK]) ours = true // forward onto our entry
  else if (ours) { ours = false; pressBack() }
  settle()
}

/** Set by the shell: a conversation or a pushed page is open on the phone. */
export function setBrowserBackPage(open: boolean): void {
  pageOpen = open
  settle()
}

/** Installed once, at the app's root: on the web target, while it shows the phone shell. */
export function useBrowserBack(): void {
  const mobile = useMobileShell()
  const enabled = platform.kind === 'web' && mobile
  useEffect(() => {
    if (!enabled) return
    installed = true
    window.addEventListener('popstate', popped)
    const stop = subscribeBackLayers(settle)
    settle()
    return () => {
      installed = false
      stop()
      window.removeEventListener('popstate', popped)
      clearTimeout(pending)
      pending = undefined
      dropping = false
      if (ours) { ours = false; history.back() }
    }
  }, [enabled])
}
