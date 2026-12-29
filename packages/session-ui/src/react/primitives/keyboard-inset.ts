import { useCallback, type Ref } from 'react'
import './keyboard-inset.css'

/**
 * @@@phone-keyboard-inset - How much of the page the native keyboard covers, as `--phone-keyboard-inset` on each box
 * whose style reads it: a sheet's `bottom`, a `100dvh` that subtracts it, the composer that stops padding the safe area
 * the keyboard covers. Such a box says so with one of these refs; any other box reads nothing and takes the fallback, 0.
 * Never on the root: inherited from there, each keyboard move restyled every element of the page (0.6 s at 3,700 of them
 * on an iPhone simulator).
 */
const VARIABLE = '--phone-keyboard-inset'
const boxes = new Set<HTMLElement>()
let inset: number | null = null

function write(box: HTMLElement) {
  if (!box.isConnected) boxes.delete(box)
  else if (inset === null) box.style.removeProperty(VARIABLE)
  else box.style.setProperty(VARIABLE, `${inset}px`)
}

/** What the phone shell last read; null when no shell is mounted. */
export function setKeyboardInset(next: number | null) {
  inset = next
  boxes.forEach(write)
}

export function keyboardInset() { return inset ?? 0 }

/** The ref of a box whose style reads the variable. A box that has left the page is dropped at the next call. */
export function readsKeyboardInset(box: HTMLElement | null) {
  if (!box) return
  boxes.forEach(write)
  boxes.add(box)
  box.setAttribute('data-reads-keyboard', '')
  write(box)
}

/** `readsKeyboardInset` for a box that already has a ref. */
export function useKeyboardInsetRef<T extends HTMLElement>(ref: Ref<T> | undefined) {
  return useCallback((box: T | null) => {
    readsKeyboardInset(box)
    if (typeof ref === 'function') ref(box)
    else if (ref) ref.current = box
  }, [ref])
}
