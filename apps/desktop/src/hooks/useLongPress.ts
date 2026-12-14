import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type TouchEvent as ReactTouchEvent } from 'react'
import { longPressGesture } from '@/lib/longPress'

/** A React row's long press: the one gesture (`longPressGesture`), bound through React's events. */
export function useLongPress(onLongPress: (at: { x: number; y: number }) => void) {
  const latest = useRef(onLongPress)
  latest.current = onLongPress
  const [gesture] = useState(() => longPressGesture(at => latest.current(at)))
  useEffect(() => gesture.clear, [gesture])
  return {
    onPointerDown: (event: Pick<PointerEvent, 'pointerType' | 'pointerId' | 'clientX' | 'clientY' | 'target'>) => gesture.down(event),
    onPointerMove: (event: Pick<PointerEvent, 'clientX' | 'clientY'>) => gesture.move(event),
    onPointerUp: gesture.clear,
    onPointerCancel: gesture.cancel,
    onPointerLeave: gesture.clear,
    onClickCapture: ({ nativeEvent }: ReactMouseEvent) => gesture.click(nativeEvent),
    onTouchStart: (event: ReactTouchEvent) => gesture.touchStart(event.nativeEvent),
    onTouchEnd: (event: ReactTouchEvent) => gesture.touchEnd(event.nativeEvent),
    onTouchCancel: gesture.cancel,
  }
}
