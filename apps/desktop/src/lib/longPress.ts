import { stillHolding } from '@/lib/held-touch'

const LONG_PRESS_MS = 500
const LONG_PRESS_MOVE_CANCEL_PX = 10

/**
 * 触摸长按:按住 500ms 不动算长按,挪开 10px 以上作废。只认触摸 —— 它是手机上悬停 / 右键的替身;
 * 鼠标在桌面按住不动是划选文字的起手,❌ 当长按。
 * 长按成立后那一下松手 ❌ 再合成 click:面板 / 卡片正从手指底下长出来,那个 click 会把它当场关掉或点中某一行。
 * 成立那一刻轻震一下,和系统长按一样告诉手指「到了」(安卓壳在 manifest 里声明了 VIBRATE;没有振动器的环境里这一句什么也不做)。
 *
 * One gesture for every long press: React rows take it through `useLongPress`, a task's message card (drawn outside
 * React) binds its listeners itself. `starts` says whether a press on this target is a long press at all.
 */
export function longPressGesture(onLongPress: (at: { x: number; y: number }) => void, starts: (target: EventTarget | null) => boolean = () => true) {
  let timer: ReturnType<typeof setTimeout> | null = null
  let start: { x: number; y: number; pointerId: number } | null = null
  let touchId: number | undefined
  let fired = false
  const clear = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
    start = null
  }
  // @@@hold-claim: a hold that fired owns Android's contextmenu for it, whenever it comes (before or after the lift),
  // until another press begins or the hold is cancelled; then nothing of it is left to claim.
  const end = () => {
    clear()
    fired = false
  }
  const fire = (at: { x: number; y: number }) => {
    clear()
    fired = true
    navigator.vibrate?.(10)
    onLongPress(at)
  }
  return {
    down(event: Pick<PointerEvent, 'pointerType' | 'pointerId' | 'clientX' | 'clientY' | 'target'>) {
      end()
      touchId = undefined
      if (event.pointerType !== 'touch' || !starts(event.target)) return
      const at = { x: event.clientX, y: event.clientY }
      start = { ...at, pointerId: event.pointerId }
      timer = setTimeout(() => fire(at), LONG_PRESS_MS)
    },
    move(event: Pick<PointerEvent, 'clientX' | 'clientY'>) {
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) >= LONG_PRESS_MOVE_CANCEL_PX) end()
    },
    /** The finger lifted or left: no hold to time any more (one that fired still owns its contextmenu). */
    clear,
    /** The system took the touch back (pointercancel, touchcancel): the hold is gone. */
    cancel: end,
    click(event: Pick<MouseEvent, 'detail'> & Partial<Pick<PointerEvent, 'pointerId'>>) {
      if (event.detail > 0 && event.pointerId !== undefined && event.pointerId === start?.pointerId) clear()
    },
    touchStart(event: TouchEvent) { touchId = event.changedTouches[0]?.identifier },
    touchEnd(event: TouchEvent) {
      if (stillHolding(event, touchId)) return
      clear()
      if (fired) event.preventDefault()
    },
    /** Android's own contextmenu for this hold: before the timer, the hold fires now; after it, it was this hold's, once. */
    claim(): boolean {
      if (fired) return true
      if (!start) return false
      fire(start)
      return true
    },
  }
}
