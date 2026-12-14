import { Capacitor } from '@capacitor/core'
import { createContext, useLayoutEffect, useState } from 'react'

/** How the keyboard moves to where it was last told to be: the native shell's own duration (ms) and CSS easing. */
export interface KeyboardMotion {
  duration: number
  easing: string
}

export interface PhoneViewport {
  /** null leaves sizing to CSS (disabled, hidden, or temporarily unmeasurable). Never zero. */
  viewportHeight: number | null
  viewportOffsetTop: number
  /** A real editable control has focus; this does not claim that an IME is visible. */
  inputFocused: boolean
  /** Android WindowInsets IME visibility; null means no current native observation. */
  keyboardVisible: boolean | null
  /** The native keyboard's motion into the current height; null where the browser resizes the viewport itself. */
  keyboardMotion?: KeyboardMotion | null
}

export const PhoneViewportContext = createContext<PhoneViewport | null>(null)

const INACTIVE: PhoneViewport = { viewportHeight: null, viewportOffsetTop: 0, inputFocused: false, keyboardVisible: null }
const TEXT_INPUT_TYPES = new Set(['text', 'search', 'tel', 'url', 'email', 'password', 'number'])

function editableFocused(): boolean {
  const active = document.activeElement
  if (!(active instanceof HTMLElement) || active.closest('[inert]')) return false
  if (active instanceof HTMLTextAreaElement) return !active.disabled && !active.readOnly
  if (active instanceof HTMLInputElement) return TEXT_INPUT_TYPES.has(active.type) && !active.disabled && !active.readOnly
  const editable = active.closest('[contenteditable]')
  return editable !== null && ['true', '', 'plaintext-only'].includes(editable.getAttribute('contenteditable') ?? '')
}

function positive(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

/** What the native shell last said of the keyboard (@@@keyboard-told-to-page). */
interface NativeKeyboard {
  inset: number
  motion: KeyboardMotion
}

function readViewport(keyboardVisible: boolean | null = null, native: NativeKeyboard | null = null): PhoneViewport {
  if (document.visibilityState === 'hidden') return INACTIVE
  // @@@keyboard-told-to-page - In the app the keyboard never resizes the WebView: the native shell says how much of it the
  // keyboard covers, and the page ends there. WKWebView still shrinks its visual viewport under a keyboard; it is not read.
  if (Capacitor.isNativePlatform()) {
    const height = window.innerHeight - (native?.inset ?? 0)
    return { viewportHeight: positive(height) ? height : null, viewportOffsetTop: 0, inputFocused: editableFocused(), keyboardVisible,
      keyboardMotion: native?.motion ?? null }
  }
  const viewport = window.visualViewport
  // Pinch zoom belongs to the browser. Reflowing the shell to the zoomed rectangle would zoom it twice.
  const useVisual = viewport && viewport.scale === 1 && positive(viewport.height)
  const height = useVisual ? viewport.height : window.innerHeight
  const offset = useVisual ? viewport.offsetTop : 0
  return {
    viewportHeight: positive(height) ? height : null,
    viewportOffsetTop: Number.isFinite(offset) ? Math.max(0, offset) : 0,
    inputFocused: editableFocused(),
    keyboardVisible,
  }
}

/**
 * @@@phone-keyboard-inset - How much of the page the keyboard covers, as `--phone-keyboard-inset` on the root: the one place
 * a box outside the phone shell's height reads where the page ends (a fixed full-screen page `bottom: var(...)`, a
 * `100dvh` that subtracts it). Written here and nowhere else, from the same snapshot the shell ends at. In a browser the
 * keyboard resizes the page or its visual viewport itself, so it is 0 there. Each mounted shell (the first-run page and
 * the product can both be) holds it; the last one gone removes it.
 */
let insetHolders = 0
function writeKeyboardInset(viewport: PhoneViewport) {
  const inset = Capacitor.isNativePlatform() && viewport.viewportHeight !== null ? Math.max(0, window.innerHeight - viewport.viewportHeight) : 0
  document.documentElement.style.setProperty('--phone-keyboard-inset', `${inset}px`)
}

/**
 * Phone-shell geometry: the keyboard the native shell reports (@@@keyboard-told-to-page), or in a browser the visual viewport.
 * No screen-size or height-loss heuristic identifies a keyboard: a floating window and rotation also resize.
 * Native keyboardVisible takes precedence over inputFocused; unknown browsers can fall back to focus.
 * Pass the existing useMobileShell result so Electron and a wide desktop web view remain untouched.
 */
export function usePhoneViewport(enabled: boolean): PhoneViewport {
  const [snapshot, setSnapshot] = useState<PhoneViewport>(() => enabled ? readViewport() : INACTIVE)
  useLayoutEffect(() => {
    if (!enabled) return
    let live = true
    let keyboardVisible: boolean | null = null
    let native: NativeKeyboard | null = null
    insetHolders++
    const update = () => {
      if (!live) return
      if (document.visibilityState === 'hidden') keyboardVisible = null
      const next = readViewport(keyboardVisible, native)
      writeKeyboardInset(next)
      setSnapshot((current) => current.viewportHeight === next.viewportHeight
        && current.viewportOffsetTop === next.viewportOffsetTop && current.inputFocused === next.inputFocused
        && current.keyboardVisible === next.keyboardVisible && current.keyboardMotion === next.keyboardMotion ? current : next)
    }
    const onKeyboard = (event: Event) => {
      // Capacitor.triggerWindowJSEvent copies JSON fields onto Event itself, not CustomEvent.detail.
      const { visible, inset, duration, easing, phase } = event as Event & { visible?: unknown; inset?: unknown; duration?: unknown; easing?: unknown; phase?: unknown }
      if (!live || document.visibilityState === 'hidden') return
      if (typeof visible === 'boolean') keyboardVisible = visible
      // A keyboard at rest where the page already ends ("settled" after a "target") leaves the page's own move running.
      const arrived = phase !== 'target' && inset === native?.inset
      if (typeof inset === 'number' && Number.isFinite(inset) && inset >= 0 && !arrived) {
        native = { inset, motion: { duration: typeof duration === 'number' && duration > 0 ? duration : 0, easing: typeof easing === 'string' ? easing : 'linear' } }
      }
      update()
    }
    // focusout runs before document.activeElement settles; focusin handles a move to another input synchronously.
    const afterFocus = () => { queueMicrotask(update) }
    const viewport = window.visualViewport
    viewport?.addEventListener('resize', update)
    viewport?.addEventListener('scroll', update)
    window.addEventListener('resize', update)
    window.addEventListener('orientationchange', update)
    window.addEventListener('pageshow', update)
    window.addEventListener('gugu:phone-keyboard', onKeyboard)
    document.addEventListener('visibilitychange', update)
    document.addEventListener('focusin', update)
    document.addEventListener('focusout', afterFocus)
    update()
    return () => {
      live = false
      viewport?.removeEventListener('resize', update)
      viewport?.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
      window.removeEventListener('orientationchange', update)
      window.removeEventListener('pageshow', update)
      window.removeEventListener('gugu:phone-keyboard', onKeyboard)
      document.removeEventListener('visibilitychange', update)
      document.removeEventListener('focusin', update)
      document.removeEventListener('focusout', afterFocus)
      if (--insetHolders === 0) document.documentElement.style.removeProperty('--phone-keyboard-inset')
    }
  }, [enabled])
  return enabled ? snapshot : INACTIVE
}
