// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { createNode, createReactHarness } from '../../../support/testHarness'

vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => true } }))
const { usePhoneViewport } = await import('../../../../apps/desktop/src/mobile/usePhoneViewport')

let h: ReturnType<typeof createReactHarness>
afterEach(() => { h?.cleanup() })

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
