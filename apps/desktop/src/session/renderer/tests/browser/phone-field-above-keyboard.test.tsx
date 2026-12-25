import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { useFocusedFieldAboveKeyboard } from '@/components/chat/useFocusedFieldAboveKeyboard'
import { PhoneViewportContext } from '@/mobile/usePhoneViewport'

// As the phone's settings pages are built: the frame, and in it the page that scrolls.
function Frame() {
  const frame = useFocusedFieldAboveKeyboard<HTMLDivElement>()
  return <div ref={frame} style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
    <div data-page style={{ flex: 1, overflowY: 'auto' }}>
      <div style={{ height: 240 }} />
      <input data-field="low" />
      <textarea data-field="lower" />
      <div style={{ height: 240 }} />
    </div>
  </div>
}

it('the field being typed in stays above the keyboard that shortens the page', async () => {
  const container = document.createElement('div')
  container.style.cssText = 'display: flex; flex-direction: column; width: 360px; height: 400px'
  document.body.append(container)
  const root = createRoot(container)
  const show = (viewportHeight: number) => flushSync(() => root.render(
    <PhoneViewportContext.Provider value={{ viewportHeight, viewportOffsetTop: 0, inputFocused: false, keyboardVisible: null }}>
      <Frame />
    </PhoneViewportContext.Provider>))
  for (const name of ['low', 'lower']) {
    container.style.height = '400px'
    show(700)
    container.querySelector('[data-page]')!.scrollTop = 0
    const field = container.querySelector<HTMLElement>(`[data-field=${name}]`)!
    field.focus({ preventScroll: true })
    // The keyboard: the page is shorter, and nothing has scrolled it.
    container.style.height = '150px'
    expect(field.getBoundingClientRect().top).toBeGreaterThan(container.getBoundingClientRect().bottom)
    show(400)
    await vi.waitFor(() => expect(field.getBoundingClientRect().bottom).toBeLessThanOrEqual(container.getBoundingClientRect().bottom + 0.5))
    field.blur()
  }
  root.unmount()
  container.remove()
})
