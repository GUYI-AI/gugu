import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { PhoneViewportContext } from '@/mobile/usePhoneViewport'

const DEFAULT_PICKER_HEIGHT = 296

/** A picker fills only the part of the keyboard slot that the system IME is not occupying. */
export function usePhonePickerTransition(enabled: boolean, panelOpen: boolean, close: () => void) {
  const viewport = useContext(PhoneViewportContext)
  const openHeight = viewport?.viewportHeight
  const frame = useRef({ width: 0, closedHeight: 0, imeVisible: false })
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [heights, setHeights] = useState({ pickerHeight: 0, occupiedHeight: 0 })
  const [fromPicker, setFromPicker] = useState(false)
  const resetTimer = useCallback(() => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
  }, [])
  const cancelReturn = useCallback(() => {
    resetTimer()
    setFromPicker(false)
  }, [resetTimer])
  // Closing the tray (even by timeout) does not mean the keyboard finished moving.
  const releaseTray = useCallback(() => {
    resetTimer()
    close()
  }, [resetTimer, close])

  useLayoutEffect(() => {
    if (!enabled || !openHeight) return
    const previous = frame.current
    const width = window.innerWidth
    const visible = viewport?.keyboardVisible === true || (viewport?.keyboardVisible == null && !!viewport?.inputFocused)
    const closed = width !== previous.width ? openHeight : Math.max(previous.closedHeight, openHeight)
    // A focus/IME notification can precede the resize in either direction. Keep measuring that resize to the end.
    // On the way back to the editor, Android may resize before it reports the keyboard.
    const handingOff = fromPicker && viewport?.inputFocused
    const occupancy = visible || previous.imeVisible || handingOff ? Math.max(0, closed - openHeight) : 0
    frame.current = { width, closedHeight: closed, imeVisible: visible || occupancy > 0 }
    if (fromPicker && !panelOpen && !occupancy && (!viewport?.inputFocused || previous.imeVisible && !visible)) cancelReturn()
    setHeights(current => {
      // Only learn from a keyboard opened directly in the editor. A return from a picker or a
      // shrinking inset can expose an intermediate height even while Android reports visible.
      const opening = occupancy > 0 && (current.occupiedHeight === 0 || occupancy > current.pickerHeight)
      const learn = visible && !panelOpen && !fromPicker && opening
      const pickerHeight = learn ? occupancy : current.pickerHeight
      return current.pickerHeight === pickerHeight && current.occupiedHeight === occupancy ? current : { pickerHeight, occupiedHeight: occupancy }
    })
  }, [enabled, openHeight, viewport?.keyboardVisible, viewport?.inputFocused, panelOpen, fromPicker, cancelReturn])

  useLayoutEffect(() => {
    const { occupiedHeight, pickerHeight } = heights
    if (fromPicker && panelOpen && occupiedHeight > 0 && occupiedHeight >= pickerHeight - 1) releaseTray()
  }, [fromPicker, panelOpen, heights, releaseTray])

  const returnToKeyboard = useCallback(() => {
    if (!enabled || !panelOpen) return
    if (!viewport || !frame.current.width) return releaseTray()
    // Android can resize before its first IME notification. Starting a fall now would keep the tray above the rising keyboard.
    setFromPicker(true)
    resetTimer()
    timer.current = setTimeout(releaseTray, 700)
  }, [releaseTray, enabled, panelOpen, resetTimer, viewport])
  useEffect(() => resetTimer, [resetTimer])
  return { pickerHeight: heights.pickerHeight || DEFAULT_PICKER_HEIGHT, occupiedHeight: heights.occupiedHeight, returnToKeyboard, cancelReturn }
}
