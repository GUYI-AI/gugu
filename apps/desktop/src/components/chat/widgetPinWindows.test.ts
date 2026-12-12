// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { WidgetPinWindows } from './widgetPinWindows'

describe("a chat's floating window of pinned widgets", () => {
  it('shows the newest pin, one opened from its bubble, and keeps what the reader closed and where it was dragged', () => {
    localStorage.clear()
    const windows = new WidgetPinWindows('pins-test')
    expect(windows.shown('c', ['new', 'old'])).toBe('new')
    windows.open('c', 'old')
    expect(windows.shown('c', ['new', 'old'])).toBe('old')
    windows.close('old')
    expect(windows.shown('c', ['new', 'old'])).toBe('new')
    windows.close('new')
    expect(windows.shown('c', ['new', 'old'])).toBeNull()
    windows.place('c', { right: 40, top: 20 })
    const again = new WidgetPinWindows('pins-test')
    expect(again.shown('c', ['new', 'old'])).toBeNull()
    expect(again.spots.get('c')).toEqual({ right: 40, top: 20 })
    // Opening a closed one from its bubble brings it back, for good.
    again.open('c', 'new')
    expect(new WidgetPinWindows('pins-test').shown('c', ['new'])).toBe('new')
  })
})
