// @vitest-environment jsdom
import { act, useLayoutEffect } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { createNode, createReactHarness } from '../../../support/testHarness'

vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => true } }))
const { usePhoneViewport } = await import('../../../../apps/desktop/src/mobile/usePhoneViewport')
const { readsKeyboardInset } = await import('@gugu/session-ui/react/primitives')

// A box whose style reads the inset, on the page before any shell is.
const box = document.body.appendChild(document.createElement('div'))
readsKeyboardInset(box)
const boxInset = () => box.style.getPropertyValue('--phone-keyboard-inset')

let h: ReturnType<typeof createReactHarness>
afterEach(() => { h?.cleanup(); vi.unstubAllGlobals() })

let seen: ReturnType<typeof usePhoneViewport> | null = null
function Reader() {
  seen = usePhoneViewport(true)
  return null
}

function keyboard(fields: Record<string, unknown>) {
  window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'), fields))
}

// @@@keyboard-told-to-page - In the app the keyboard never resizes the WebView. The page ends where the native shell says
// the keyboard covers it, and moves on the keyboard's own duration and curve; the visual viewport, which WKWebView still
// shrinks under a keyboard, is not read.
it('ends the page where the native shell says the keyboard covers it, ignoring the visual viewport', async () => {
  h = createReactHarness()
  Object.defineProperty(window, 'innerHeight', { value: 778, configurable: true })
  Object.defineProperty(window, 'visualViewport', { value: Object.assign(new EventTarget(), { height: 500, offsetTop: 40, scale: 1 }), configurable: true })
  await h.render(createNode(Reader, {}))
  expect(seen).toMatchObject({ viewportHeight: 778, viewportOffsetTop: 0, keyboardMotion: null })

  await act(async () => { keyboard({ inset: 362, duration: 250, easing: 'cubic-bezier(0.1, 0.7, 0.2, 1)' }) })
  expect(seen).toMatchObject({ viewportHeight: 416, viewportOffsetTop: 0, keyboardVisible: null,
    keyboardMotion: { duration: 250, easing: 'cubic-bezier(0.1, 0.7, 0.2, 1)' } })

  // Android also says whether the IME shows; a report without an inset keeps the last one.
  await act(async () => { keyboard({ visible: true }) })
  expect(seen).toMatchObject({ viewportHeight: 416, keyboardVisible: true })

  await act(async () => { keyboard({ visible: false, inset: 0, duration: 0, easing: 'linear' }) })
  expect(seen).toMatchObject({ viewportHeight: 778, keyboardVisible: false, keyboardMotion: { duration: 0, easing: 'linear' } })
})

it.each([false, true])('keeps the keyboard duration and only uses a supported spring (support: %s)', async (supported) => {
  const easing = 'linear(0, 0.55, 0.85, 0.97, 1)'
  const supports = vi.fn((property: string, value: string) =>
    property === 'animation-timing-function' && value === easing && supported)
  vi.stubGlobal('CSS', { ...window.CSS, supports })
  h = createReactHarness()
  await h.render(createNode(Reader, {}))
  await act(async () => { keyboard({ inset: 300, duration: 0, easing: 'linear', phase: 'target' }) })
  await act(async () => { keyboard({ inset: 0, duration: 280, easing, phase: 'target' }) })
  expect(seen).toMatchObject({ viewportHeight: innerHeight, keyboardMotion: { duration: 280, easing: supported ? easing : 'linear' } })
})

// The native shell tells where the keyboard is going, then where it came to rest. Resting where it was going changes
// nothing, so the page's own move is not cut short; resting elsewhere ends the page there at once.
it('a keyboard resting where it was going keeps the move; one stopped elsewhere ends the page there at once', async () => {
  h = createReactHarness()
  Object.defineProperty(window, 'innerHeight', { value: 778, configurable: true })
  await h.render(createNode(Reader, {}))
  const motion = { duration: 250, easing: 'linear(0, 1)' }
  await act(async () => { keyboard({ visible: true, inset: 296, ...motion, phase: 'target' }) })
  const going = seen
  await act(async () => { keyboard({ visible: true, inset: 296, duration: 0, easing: 'linear', phase: 'settled' }) })
  expect(seen).toBe(going)
  await act(async () => { keyboard({ visible: false, inset: 0, ...motion, phase: 'target' }) })
  await act(async () => { keyboard({ visible: true, inset: 128, duration: 0, easing: 'linear', phase: 'interrupted' }) })
  expect(seen).toMatchObject({ viewportHeight: 650, keyboardVisible: true, keyboardMotion: { duration: 0, easing: 'linear' } })
})

// A report without an inset (an Android shell from before the inset was told) leaves the page at the WebView's height.
it('a report without an inset leaves the page at the full height', async () => {
  h = createReactHarness()
  Object.defineProperty(window, 'innerHeight', { value: 778, configurable: true })
  await h.render(createNode(Reader, {}))
  await act(async () => { keyboard({ visible: true }) })
  expect(seen).toMatchObject({ viewportHeight: 778, keyboardVisible: true, keyboardMotion: null })
})

// @@@phone-keyboard-inset - What lies outside the shell's height (a fixed full-screen page, a 100dvh menu) ends above the
// keyboard by a variable on its own box, written only by the shell's own reading; the last shell gone removes it. The root
// never carries it: inherited from there, each keyboard move restyled the whole page.
it('writes the covered part onto the boxes that read it, held until the last shell is gone', async () => {
  h = createReactHarness()
  Object.defineProperty(window, 'innerHeight', { value: 778, configurable: true })
  function Two() { return [createNode(Reader, { key: 'a' }), createNode(Reader, { key: 'b' })] }
  await h.render(createNode(Two, {}))
  expect(boxInset()).toBe('0px')
  await act(async () => { keyboard({ visible: true, inset: 312, duration: 285, easing: 'linear', phase: 'target' }) })
  expect(boxInset()).toBe('312px')
  expect(document.documentElement.getAttribute('style') ?? '').not.toContain('--phone-keyboard-inset')
  await h.render(createNode(Reader, { key: 'a' }))
  expect(boxInset()).not.toBe('')
  await h.render(null)
  expect(boxInset()).toBe('')
})

// The inset is read with the shell's height, not from the window when it is written: a window that grows with the keyboard
// leaves the shell where it was, and the box still follows the keyboard.
it('follows the keyboard when the window and the keyboard change together and the shell keeps its height', async () => {
  h = createReactHarness()
  Object.defineProperty(window, 'innerHeight', { value: 778, configurable: true })
  await h.render(createNode(Reader, {}))
  await act(async () => { keyboard({ visible: true, inset: 300, duration: 0, easing: 'linear' }) })
  expect(seen).toMatchObject({ viewportHeight: 478 })
  expect(boxInset()).toBe('300px')
  Object.defineProperty(window, 'innerHeight', { value: 738, configurable: true })
  await act(async () => { keyboard({ visible: true, inset: 260, duration: 0, easing: 'linear' }) })
  expect(seen).toMatchObject({ viewportHeight: 478 })
  expect(boxInset()).toBe('260px')
})

// A box in the shell measures itself in its own layout effect (the dock's keyboard follow), which runs before the shell's:
// a box that reads the variable already has the new one there, or the measure takes a bottom pad from the keyboard before.
it('a layout effect inside the shell already reads the new inset', async () => {
  h = createReactHarness()
  Object.defineProperty(window, 'innerHeight', { value: 778, configurable: true })
  const read: string[] = []
  function Box({ height }: { height: number | null }) {
    useLayoutEffect(() => { read.push(`${height}:${boxInset()}`) }, [height])
    return null
  }
  function Shell() { return createNode(Box, { height: usePhoneViewport(true).viewportHeight }) }
  await h.render(createNode(Shell, {}))
  await act(async () => { keyboard({ visible: true, inset: 304, duration: 0, easing: 'linear' }) })
  await act(async () => { keyboard({ visible: false, inset: 0, duration: 0, easing: 'linear' }) })
  expect(read.slice(-2)).toEqual(['474:304px', '778:0px'])
})

// The product's shell mounts under the first-run page while the keyboard is already up: it starts from what the native
// shell last said, and the box keeps the inset instead of going back to 0 until the next report.
it('a shell mounted while the keyboard is up starts from the last report', async () => {
  h = createReactHarness()
  Object.defineProperty(window, 'innerHeight', { value: 720, configurable: true })
  const motion = { duration: 285, easing: 'linear' }
  let late: ReturnType<typeof usePhoneViewport> | null = null
  function Late() { late = usePhoneViewport(true); return null }
  function Gate({ product }: { product: boolean }) { return [createNode(Reader, { key: 'first-run' }), product ? createNode(Late, { key: 'product' }) : null] }
  await h.render(createNode(Gate, { product: false }))
  await act(async () => { keyboard({ visible: true, inset: 312, ...motion, phase: 'target' }) })
  await h.render(createNode(Gate, { product: true }))
  expect(late).toMatchObject({ viewportHeight: 408, keyboardVisible: true, keyboardMotion: motion })
  expect(boxInset()).toBe('312px')
  await h.render(null)
  await h.render(createNode(Reader, {}))
  expect(seen).toMatchObject({ viewportHeight: 720, keyboardVisible: null, keyboardMotion: null })
})
