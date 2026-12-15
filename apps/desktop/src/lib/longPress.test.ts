// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { longPressGesture } from './longPress'

// The one long press every row and message card binds (`useLongPress`, `bindMessageQuoteTouchMenu`).
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

const touch = (x = 10, y = 20, target: EventTarget | null = document.body) => ({ pointerType: 'touch', pointerId: 7, clientX: x, clientY: y, target })

it('fires once after a held 500 ms, where the finger went down', () => {
  const open = vi.fn()
  const gesture = longPressGesture(open)
  gesture.down(touch())
  vi.advanceTimersByTime(499)
  expect(open).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(open).toHaveBeenCalledWith({ x: 10, y: 20 })
  expect(open).toHaveBeenCalledTimes(1)
})

it('is no long press for a mouse, a moved finger, or a target it does not start on', () => {
  const open = vi.fn()
  const gesture = longPressGesture(open, (target) => target !== document.body)
  gesture.down({ ...touch(), pointerType: 'mouse' })
  gesture.down(touch()) // body: refused by `starts`
  vi.advanceTimersByTime(600)
  const other = longPressGesture(open)
  other.down(touch())
  other.move({ clientX: 25, clientY: 20 })
  vi.advanceTimersByTime(600)
  expect(open).not.toHaveBeenCalled()
})

it("claims Android's own contextmenu for the hold it is timing, once, and drops the lift's click", () => {
  const open = vi.fn()
  const gesture = longPressGesture(open)
  expect(gesture.claim(document.body)).toBe(false)
  gesture.down(touch())
  expect(gesture.claim(document.body)).toBe(true)
  expect(open).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(600)
  // That was the hold's one contextmenu: another is someone else's.
  expect(gesture.claim(document.body)).toBe(false)
  expect(open).toHaveBeenCalledTimes(1)
  const lift = { changedTouches: [{ identifier: 1 }], targetTouches: [], preventDefault: vi.fn() } as unknown as TouchEvent
  gesture.touchStart({ changedTouches: [{ identifier: 1 }] } as unknown as TouchEvent)
  gesture.touchEnd(lift)
  expect(lift.preventDefault).toHaveBeenCalled()
})

// @@@hold-claim: a fired hold is owed Android's one contextmenu for it, before or after the lift, on what was held.
it("keeps a fired hold's claim after the lift: Android's late contextmenu opens nothing more, once", () => {
  const open = vi.fn()
  const gesture = longPressGesture(open)
  gesture.down(touch())
  vi.advanceTimersByTime(500)
  gesture.clear() // pointerup
  gesture.touchEnd({ changedTouches: [], targetTouches: [], preventDefault: vi.fn() } as unknown as TouchEvent)
  expect(gesture.claim(document.body)).toBe(true)
  expect(gesture.claim(document.body)).toBe(false)
  expect(open).toHaveBeenCalledTimes(1)
})

it('claims only a contextmenu on what was held', () => {
  const held = document.body.appendChild(document.createElement('button'))
  const inside = held.appendChild(document.createElement('span'))
  const other = document.body.appendChild(document.createElement('a'))
  const gesture = longPressGesture(vi.fn())
  gesture.down(touch(10, 20, held))
  vi.advanceTimersByTime(500)
  expect(gesture.claim(other)).toBe(false)
  expect(gesture.claim(inside)).toBe(true)
  held.remove(); other.remove()
})

it('leaves a link inside held padding its own menu: the padding hold claims nothing on it', () => {
  const padding = document.body.appendChild(document.createElement('div'))
  const link = padding.appendChild(document.createElement('a'))
  link.href = 'https://example.com/'
  const gesture = longPressGesture(vi.fn())
  gesture.down(touch(10, 20, padding))
  vi.advanceTimersByTime(500)
  expect(gesture.claim(link)).toBe(false)
  expect(gesture.claim(padding)).toBe(true)
  padding.remove()
})

it('leaves nothing to claim once another press begins', () => {
  const open = vi.fn()
  const gesture = longPressGesture(open)
  gesture.down(touch())
  vi.advanceTimersByTime(500)
  gesture.down({ ...touch(), pointerType: 'mouse' }) // a right press of its own
  expect(gesture.claim(document.body)).toBe(false)
  expect(open).toHaveBeenCalledTimes(1)
})

it('leaves nothing to claim once a fired hold is cancelled', () => {
  const open = vi.fn()
  const gesture = longPressGesture(open)
  gesture.down(touch())
  vi.advanceTimersByTime(500)
  gesture.cancel() // pointercancel, touchcancel, or a key
  expect(gesture.claim(document.body)).toBe(false)
})

it("ends a fired hold's claim at a key: the keyboard's own menu (Escape, then the menu key) is the keyboard's", () => {
  const gesture = longPressGesture(vi.fn())
  gesture.down(touch())
  vi.advanceTimersByTime(500)
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  expect(gesture.claim(document.body)).toBe(false)
})
