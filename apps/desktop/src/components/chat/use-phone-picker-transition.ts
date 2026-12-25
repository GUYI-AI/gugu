import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { PhoneViewportContext } from '@/mobile/usePhoneViewport'

const DEFAULT_PICKER_HEIGHT = 296

/** A picker fills only the part of the keyboard slot that the system IME is not occupying. */
export function usePhonePickerTransition(enabled: boolean, panelOpen: boolean, close: () => void) {
  const viewport = useContext(PhoneViewportContext)
  const height = enabled ? viewport?.viewportHeight ?? 0 : 0
  const [frame, setFrame] = useState({ width: 0, closedHeight: 0, occupiedHeight: 0, peakHeight: 0 })
  const [pickerHeight, setPickerHeight] = useState(0)
  const [handoff, setHandoff] = useState<'waiting' | 'released' | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const resetTimer = useCallback(() => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
  }, [])
  const cancelReturn = useCallback(() => {
    resetTimer()
    setHandoff(null)
  }, [resetTimer])

  // The shell and tray must lay out in one commit: keyboardFollow reads the dock in its layout effect.
  // The width of that same reading, ❌ `window.innerWidth`: asked for while drawing, the browser lays the page out to answer.
  const width = viewport?.viewportWidth ?? 0
  const closedHeight = width === frame.width ? Math.max(frame.closedHeight, height) : height
  const visible = viewport?.keyboardVisible ?? viewport?.inputFocused
  // The keyboard may resize before it reports visibility, including after a tray has started to fall.
  const occupied = visible || frame.occupiedHeight > 0 || (handoff && viewport?.inputFocused)
  const occupiedHeight = height && occupied ? closedHeight - height : 0
  // Keep a receding keyboard out of the next tray, even if the handoff ends halfway down.
  // A new opening starts from zero and can teach a shorter height.
  const peakHeight = occupiedHeight ? Math.max(frame.peakHeight, occupiedHeight) : 0
  const canMeasure = visible && !panelOpen && !handoff && !viewport?.keyboardMotion?.interrupted
  useLayoutEffect(() => {
    if (!height) return
    if (width !== frame.width || closedHeight !== frame.closedHeight || occupiedHeight !== frame.occupiedHeight || peakHeight !== frame.peakHeight) {
      setFrame({ width, closedHeight, occupiedHeight, peakHeight })
    }
    if (canMeasure && occupiedHeight > 0 && occupiedHeight === peakHeight) setPickerHeight(occupiedHeight)
  }, [height, width, closedHeight, occupiedHeight, peakHeight, canMeasure, frame])

  useLayoutEffect(() => {
    if (!height || !handoff) return
    if (!occupiedHeight) {
      if (frame.occupiedHeight || (!panelOpen && !viewport?.inputFocused)) {
        cancelReturn()
        if (panelOpen) close()
      }
      return
    }
    // A native report already gives the destination. The initial layout estimate is never a measured height.
    if (panelOpen && (viewport?.keyboardMotion || occupiedHeight >= pickerHeight)) close()
    // The first animation callback runs before the tray-free frame paints. Give the slot to the editor
    // only if the same keyboard is still visible across that paint. A resize or dismissal cancels it.
    if (handoff === 'released' && !panelOpen && visible) {
      let next = requestAnimationFrame(() => { next = requestAnimationFrame(cancelReturn) })
      return () => cancelAnimationFrame(next)
    }
  }, [height, occupiedHeight, frame.occupiedHeight, handoff, visible, viewport?.inputFocused, viewport?.keyboardMotion, panelOpen, pickerHeight, cancelReturn, close])

  const returnToKeyboard = useCallback(() => {
    if (!enabled || !panelOpen) return
    if (!height) return close()
    setHandoff('waiting')
    resetTimer()
    timer.current = setTimeout(() => { setHandoff('released'); close() }, 700)
  }, [close, enabled, height, panelOpen, resetTimer])
  useEffect(() => resetTimer, [resetTimer])
  return { pickerHeight: pickerHeight || DEFAULT_PICKER_HEIGHT, occupiedHeight, returnToKeyboard, cancelReturn }
}
