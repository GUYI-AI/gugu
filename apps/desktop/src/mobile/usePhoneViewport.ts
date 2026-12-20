import { Capacitor } from '@capacitor/core'
import { createContext, useInsertionEffect, useLayoutEffect, useState } from 'react'

/** How the keyboard moves to where it was last told to be: the native shell's own duration (ms) and CSS easing. */
export interface KeyboardMotion {
  duration: number
  easing: string
  /** A cancelled animation can leave the IME partway through its travel. */
  interrupted?: boolean
}

export interface PhoneViewport {
  /** null leaves sizing to CSS (disabled, hidden, or temporarily unmeasurable). Never zero. */
  viewportHeight: number | null
  viewportOffsetTop: number
  /** The page's width in the same reading; absent with no height. */
  viewportWidth?: number
  /** A real editable control has focus; this does not claim that an IME is visible. */
  inputFocused: boolean
  /** Android WindowInsets IME visibility; null means no current native observation. */
  keyboardVisible: boolean | null
  /** The native keyboard's motion into the current height; null where the browser resizes the viewport itself. */
  keyboardMotion?: KeyboardMotion | null
  /** How much of the page the native keyboard covers in this same reading (@@@phone-keyboard-inset); 0 or absent in a browser. */
  keyboardInset?: number
}

export const PhoneViewportContext = createContext<PhoneViewport | null>(null)

/** The page the phone shows, in client pixels. */
export interface PhonePageBox { left: number; top: number; width: number; height: number }

/**
 * The page a phone overlay sits on: the shell's reading (PhoneViewportContext) where it has one, as in the App, whose
 * keyboard does not shrink the visual viewport (@@@phone-keyboard-inset); otherwise the visual viewport.
 */
export function readPhonePage(shell: PhoneViewport | null): PhonePageBox {
  const viewport = window.visualViewport
  const shellHeight = shell?.viewportHeight ?? null
  return {
    left: viewport?.offsetLeft ?? 0,
    top: shellHeight === null ? viewport?.offsetTop ?? 0 : shell!.viewportOffsetTop,
    width: viewport?.width ?? innerWidth,
    height: shellHeight ?? viewport?.height ?? innerHeight,
  }
}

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
    return { viewportHeight: positive(height) ? height : null, viewportOffsetTop: 0, viewportWidth: window.innerWidth, inputFocused: editableFocused(), keyboardVisible,
      keyboardMotion: native?.motion ?? null, keyboardInset: positive(height) ? native?.inset ?? 0 : 0 }
  }
  const viewport = window.visualViewport
  // Pinch zoom belongs to the browser. Reflowing the shell to the zoomed rectangle would zoom it twice.
  const useVisual = viewport && viewport.scale === 1 && positive(viewport.height)
  const height = useVisual ? viewport.height : window.innerHeight
  const offset = useVisual ? viewport.offsetTop : 0
  return {
    viewportHeight: positive(height) ? height : null,
    viewportOffsetTop: Number.isFinite(offset) ? Math.max(0, offset) : 0,
    viewportWidth: window.innerWidth,
    inputFocused: editableFocused(),
    keyboardVisible,
  }
}

/** What the native shell last said, one record while any shell is mounted: a shell mounted while the keyboard is already up
 * (the product under the first-run page) starts from it, not from no keyboard. */
const keyboard: { visible: boolean | null; native: NativeKeyboard | null } = { visible: null, native: null }
const readers = new Set<() => void>()

/**
 * @@@phone-keyboard-inset - How much of the page the keyboard covers, as `--phone-keyboard-inset` on the root: where a box
 * outside the phone shell's height reads where the page ends (a body-level sheet's `bottom`, a `100dvh` that subtracts
 * it), and where the composer stops padding the safe area the keyboard covers. Written with the shell's own height, in the
 * same commit and before any layout effect measures (usePhoneViewport), so a box that reads it never moves a frame apart
 * from the shell. In a browser the keyboard resizes the page or its visual viewport itself, so it is
 * 0 there. Present while any shell is mounted (the first-run page and the product can both be); the last one gone removes it.
 */
function writeKeyboardInset(inset: number) {
  document.documentElement.style.setProperty('--phone-keyboard-inset', `${inset}px`)
}

function refresh() {
  if (readers.size === 0) return
  if (document.visibilityState === 'hidden') keyboard.visible = null
  for (const reader of readers) reader()
}

function onKeyboard(event: Event) {
  // Capacitor.triggerWindowJSEvent copies JSON fields onto Event itself, not CustomEvent.detail.
  const { visible, inset, duration, easing, phase } = event as Event & { visible?: unknown; inset?: unknown; duration?: unknown; easing?: unknown; phase?: unknown }
  if (document.visibilityState === 'hidden') return
  if (typeof visible === 'boolean') keyboard.visible = visible
  // A keyboard at rest where the page already ends ("settled" after a "target") leaves the page's own move running.
  const interrupted = phase === 'interrupted'
  const arrived = phase !== 'target' && inset === keyboard.native?.inset && interrupted === keyboard.native?.motion.interrupted
  if (typeof inset === 'number' && Number.isFinite(inset) && inset >= 0 && !arrived) {
    keyboard.native = { inset, motion: {
      duration: typeof duration === 'number' && duration > 0 ? duration : 0,
      easing: typeof easing === 'string' ? easing : 'linear',
      interrupted,
    } }
  }
  refresh()
}

// focusout runs before document.activeElement settles; focusin handles a move to another input synchronously.
const afterFocus = () => { queueMicrotask(refresh) }
const WINDOW_EVENTS = ['resize', 'orientationchange', 'pageshow'] as const
const DOCUMENT_EVENTS = ['visibilitychange', 'focusin'] as const

function listen() {
  const viewport = window.visualViewport
  viewport?.addEventListener('resize', refresh)
  viewport?.addEventListener('scroll', refresh)
  for (const type of WINDOW_EVENTS) window.addEventListener(type, refresh)
  for (const type of DOCUMENT_EVENTS) document.addEventListener(type, refresh)
  document.addEventListener('focusout', afterFocus)
  window.addEventListener('gugu:phone-keyboard', onKeyboard)
}

function unlisten() {
  const viewport = window.visualViewport
  viewport?.removeEventListener('resize', refresh)
  viewport?.removeEventListener('scroll', refresh)
  for (const type of WINDOW_EVENTS) window.removeEventListener(type, refresh)
  for (const type of DOCUMENT_EVENTS) document.removeEventListener(type, refresh)
  document.removeEventListener('focusout', afterFocus)
  window.removeEventListener('gugu:phone-keyboard', onKeyboard)
  document.documentElement.style.removeProperty('--phone-keyboard-inset')
  keyboard.visible = null
  keyboard.native = null
}

/**
 * Phone-shell geometry: the keyboard the native shell reports (@@@keyboard-told-to-page), or in a browser the visual viewport.
 * No screen-size or height-loss heuristic identifies a keyboard: a floating window and rotation also resize.
 * Native keyboardVisible takes precedence over inputFocused; unknown browsers can fall back to focus.
 * Pass the existing useMobileShell result so Electron and a wide desktop web view remain untouched.
 */
export function usePhoneViewport(enabled: boolean): PhoneViewport {
  const [snapshot, setSnapshot] = useState<PhoneViewport>(() => enabled ? readViewport(keyboard.visible, keyboard.native) : INACTIVE)
  useLayoutEffect(() => {
    if (!enabled) return
    const update = () => {
      const next = readViewport(keyboard.visible, keyboard.native)
      setSnapshot((current) => current.viewportHeight === next.viewportHeight
        && current.viewportOffsetTop === next.viewportOffsetTop && current.viewportWidth === next.viewportWidth && current.inputFocused === next.inputFocused
        && current.keyboardVisible === next.keyboardVisible && current.keyboardMotion === next.keyboardMotion
        && current.keyboardInset === next.keyboardInset ? current : next)
    }
    if (readers.size === 0) listen()
    readers.add(update)
    refresh()
    return () => {
      readers.delete(update)
      if (readers.size === 0) unlisten()
    }
  }, [enabled])
  // Before any layout effect: a box in the shell measures itself in its own (keyboard follow), which runs before this one.
  useInsertionEffect(() => { if (enabled) writeKeyboardInset(snapshot.keyboardInset ?? 0) }, [enabled, snapshot.keyboardInset])
  return enabled ? snapshot : INACTIVE
}
