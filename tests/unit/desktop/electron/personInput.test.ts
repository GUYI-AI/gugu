import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { injectInput, personJustPressed, watchPersonInput } from '../../../../apps/desktop/electron/foundation/person-input'

const page = () => {
  const contents = new EventEmitter() as unknown as WebContents
  watchPersonInput(contents)
  return contents
}
const press = (contents: WebContents) => (contents as unknown as EventEmitter).emit('before-mouse-event', {}, { type: 'mouseDown' })
const key = (contents: WebContents) => (contents as unknown as EventEmitter).emit('before-input-event', {}, { type: 'keyDown' })

describe('whether the person has just pressed in a page', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('counts their press or key for a short while', () => {
    const [clicked, typed, untouched] = [page(), page(), page()]
    press(clicked)
    key(typed)
    expect([clicked, typed, untouched].map(personJustPressed)).toEqual([true, true, false])
    vi.advanceTimersByTime(5_001)
    expect([clicked, typed].map(personJustPressed)).toEqual([false, false])
  })

  it('does not count what is put in on their behalf', () => {
    const contents = page()
    injectInput(() => { press(contents); key(contents) })
    expect(personJustPressed(contents)).toBe(false)
    press(contents)
    expect(personJustPressed(contents)).toBe(true)
  })

  it('forgets their press once the keyboard has left the page', () => {
    const contents = page()
    press(contents)
    ;(contents as unknown as EventEmitter).emit('blur')
    expect(personJustPressed(contents)).toBe(false)
    key(contents)
    expect(personJustPressed(contents)).toBe(true)
  })

  it('does not count a pointer passing over', () => {
    const contents = page()
    ;(contents as unknown as EventEmitter).emit('before-mouse-event', {}, { type: 'mouseMove' })
    expect(personJustPressed(contents)).toBe(false)
  })
})
