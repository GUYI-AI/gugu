import { isDom } from '@shared/dom-realm'
import { stillHolding } from '@/lib/held-touch'
import { navigationKeys } from '@/lib/focus-modality'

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
/** The contextmenu was for what was held: Android aims its own at what the finger pressed (or inside it). */
function onHeld(held: EventTarget | null, target: EventTarget | null): boolean {
  return isDom(held, 'Node') && isDom(target, 'Node') && held.contains(target) && controlOf(target) === controlOf(held)
}

/** A control answers for itself: a link inside held padding is its own target, never the padding hold's. */
const CONTROL = 'a[href],button,input,textarea,select,[contenteditable]'
function controlOf(node: Node): Element | null {
  return (isDom(node, 'Element') ? node : node.parentElement)?.closest(CONTROL) ?? null
}

export function longPressGesture(onLongPress: (at: { x: number; y: number }) => void, starts: (target: EventTarget | null) => boolean = () => true) {
  let timer: ReturnType<typeof setTimeout> | null = null
  let start: { x: number; y: number; pointerId: number } | null = null
  let touchId: number | undefined
  let held: EventTarget | null = null
  // The lift after a hold makes no click.
  let fired = false
  // @@@hold-claim: a hold that fired is owed Android's one contextmenu for it, before or after the lift. Only that one:
  // on what was held, used once, and gone with the next press, a key (a keyboard's own menu) or a cancel.
  let owed = false
  let keysAtFire = 0
  const clear = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
    start = null
  }
  const end = () => {
    clear()
    fired = false
    owed = false
  }
  const fire = (at: { x: number; y: number }) => {
    clear()
    fired = true
    owed = true
    keysAtFire = navigationKeys()
    navigator.vibrate?.(10)
    onLongPress(at)
  }
  return {
    down(event: Pick<PointerEvent, 'pointerType' | 'pointerId' | 'clientX' | 'clientY' | 'target'>) {
      end()
      touchId = undefined
      held = event.target
      if (event.pointerType !== 'touch' || !starts(event.target)) return
      const at = { x: event.clientX, y: event.clientY }
      start = { ...at, pointerId: event.pointerId }
      timer = setTimeout(() => fire(at), LONG_PRESS_MS)
    },
    move(event: Pick<PointerEvent, 'clientX' | 'clientY'>) {
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) >= LONG_PRESS_MOVE_CANCEL_PX) end()
    },
    /** The finger lifted or left: no hold to time any more (one that fired is still owed its contextmenu). */
    clear,
    /** The system took the touch back: nothing of the hold is left. */
    cancel: end,
    click(event: Pick<MouseEvent, 'detail'> & Partial<Pick<PointerEvent, 'pointerId'>>) {
      if (event.detail > 0 && event.pointerId !== undefined && event.pointerId === start?.pointerId) clear()
    },
    touchStart(event: TouchEvent) { touchId = event.changedTouches[0]?.identifier },
    touchEnd(event: TouchEvent) {
      if (stillHolding(event, touchId)) return
      clear()
      if (fired) { fired = false; event.preventDefault() }
    },
    /** A contextmenu on `target`: Android's own for this hold — before the timer, the hold fires now; after it, once. */
    claim(target: EventTarget | null): boolean {
      if (!onHeld(held, target)) return false
      if (owed) { owed = false; return navigationKeys() === keysAtFire }
      if (!start) return false
      fire(start)
      owed = false
      return true
    },
  }
}
