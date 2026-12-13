// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { createNode, createReactHarness } from '../../../support/testHarness'
import { useSheetKeyboardFollow } from '../../../../apps/desktop/src/components/ui/sheetKeyboardFollow'

let h: ReturnType<typeof createReactHarness>
afterEach(() => { h?.cleanup() })
vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query }))

function Follower({ element, height, top }: { element: HTMLElement; height: number; top: number }) {
  useSheetKeyboardFollow(element, { viewportHeight: height, viewportOffsetTop: top, inputFocused: false, keyboardVisible: null })
  return null
}

// The keyboard moves the laid-out sheet in one frame (adjustResize). The move is drawn on `translate`, from where the box
// was down to zero over the phone motion; layout keeps the final place (owner 12-05).
it('a keyboard resize glides the phone sheet from where it was, on translate, over the phone motion', async () => {
  h = createReactHarness()
  const popup = document.createElement('div')
  let offsetTop = 126
  Object.defineProperty(popup, 'offsetTop', { get: () => offsetTop })
  Object.defineProperty(popup, 'offsetHeight', { value: 713 })
  popup.style.setProperty('--mobile-motion-duration', '200ms')
  popup.style.setProperty('--mobile-motion-ease', 'cubic-bezier(0.2, 0.8, 0.2, 1)')
  const cancel = vi.fn()
  let progress = 0
  const animate = vi.fn().mockReturnValue({ cancel, effect: { getComputedTiming: () => ({ progress }) } })
  const layer = document.body.appendChild(document.createElement('div'))
  popup.animate = layer.animate = animate as unknown as typeof popup.animate
  layer.append(popup)

  await h.render(createNode(Follower, { element: popup, height: 839, top: 0 }))
  expect(popup.style.getPropertyValue('--gg-sheet-enter-from')).toBe('713px')
  expect(animate).not.toHaveBeenCalled()

  offsetTop = 79
  await h.render(createNode(Follower, { element: popup, height: 527, top: 0 }))
  expect(animate).toHaveBeenCalledOnce()
  expect(animate.mock.contexts[0]).toBe(popup)
  expect(animate.mock.calls[0]).toEqual([
    [{ translate: '0 47px' }, { translate: '0 0' }],
    { duration: 200, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
  ])

  // Reverse after 24 of the 47 pixels were travelled. No competing animation, no snap to either endpoint.
  progress = 24 / 47
  offsetTop = 126
  await h.render(createNode(Follower, { element: popup, height: 839, top: 0 }))
  expect(cancel).toHaveBeenCalledOnce()
  expect(animate.mock.contexts[1]).toBe(layer)
  expect(animate.mock.calls[1][0]).toEqual([{ translate: '0 -24px' }, { translate: '0 0' }])
  // A second reversal crosses back to the popup, carrying the untravelled 12px from the layer.
  progress = 0.5
  offsetTop = 79
  await h.render(createNode(Follower, { element: popup, height: 527, top: 0 }))
  expect(cancel).toHaveBeenCalledTimes(2)
  expect(animate.mock.contexts[2]).toBe(popup)
  expect(animate.mock.calls[2][0]).toEqual([{ translate: '0 35px' }, { translate: '0 0' }])
  layer.remove()
})
