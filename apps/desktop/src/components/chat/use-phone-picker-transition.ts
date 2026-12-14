import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { PhoneViewportContext } from '@/mobile/usePhoneViewport'

const DEFAULT_PICKER_HEIGHT = 296
// A smaller inset still occupies space, but cannot fit even the heading, one emoji row and the tabs (32px each).
const MIN_PICKER_HEIGHT = 3 * 32

/** A picker fills only the part of the keyboard slot that the system IME is not occupying. */
export function usePhonePickerTransition(enabled: boolean, panelOpen: boolean, close: () => void) {
  const viewport = useContext(PhoneViewportContext)
  const openHeight = viewport?.viewportHeight
  const frame = useRef({ width: 0, closedHeight: 0, imeVisible: false })
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [heights, setHeights] = useState({ pickerHeight: 0, occupiedHeight: 0 })
  const [returning, setReturning] = useState(false)
  const resetTimer = useCallback(() => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
  }, [])
  const cancelReturn = useCallback(() => {
    resetTimer()
    setReturning(false)
  }, [resetTimer])
  const completeReturn = useCallback(() => {
    cancelReturn()
    close()
  }, [cancelReturn, close])

  useLayoutEffect(() => {
    if (!enabled || !openHeight) return
    const previous = frame.current
    const width = window.innerWidth
    const visible = viewport?.keyboardVisible === true || (viewport?.keyboardVisible == null && !!viewport?.inputFocused)
    const closed = width !== previous.width ? openHeight : Math.max(previous.closedHeight, openHeight)
    // A focus/IME notification can precede the resize in either direction. Keep measuring that resize to the end.
    // On the way back to the editor, Android may resize before it reports the keyboard.
    const handingOff = returning && panelOpen && viewport?.inputFocused
    const occupancy = visible || previous.imeVisible || handingOff ? Math.max(0, closed - openHeight) : 0
    frame.current = { width, closedHeight: closed, imeVisible: visible || occupancy > 0 }
    setHeights(current => {
      const pickerHeight = visible && !panelOpen && occupancy >= MIN_PICKER_HEIGHT ? occupancy : current.pickerHeight
      return current.pickerHeight === pickerHeight && current.occupiedHeight === occupancy ? current : { pickerHeight, occupiedHeight: occupancy }
    })
  }, [enabled, openHeight, viewport?.keyboardVisible, viewport?.inputFocused, panelOpen, returning])

  useLayoutEffect(() => {
    const { occupiedHeight, pickerHeight } = heights
    if (returning && occupiedHeight >= Math.max(MIN_PICKER_HEIGHT, pickerHeight - 1)) completeReturn()
  }, [returning, heights, completeReturn])

  const returnToKeyboard = useCallback(() => {
    if (!enabled || !panelOpen) return
    if (!viewport || !frame.current.width) return completeReturn()
    // Android can resize before its first IME notification. Starting a fall now would keep the tray above the rising keyboard.
    setReturning(true)
    resetTimer()
    timer.current = setTimeout(completeReturn, 700)
  }, [completeReturn, enabled, panelOpen, resetTimer, viewport])
  useEffect(() => resetTimer, [resetTimer])
  return { pickerHeight: heights.pickerHeight || DEFAULT_PICKER_HEIGHT, occupiedHeight: heights.occupiedHeight, returnToKeyboard, cancelReturn }
}
