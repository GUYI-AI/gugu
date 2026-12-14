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

// The keyboard moves the laid-out sheet in one frame (adjustResize). Falling, the move is drawn on `translate`, from where
// the box was down to zero over the phone motion; layout keeps the final place (owner 12-05). Rising, the box lands: its old
// place is already below the WebView.
it('a falling keyboard glides the phone sheet down from where it was; a rising one lands it', async () => {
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
  popup.getAnimations = () => []
  layer.append(popup)

  await h.render(createNode(Follower, { element: popup, height: 839, top: 0 }))
  expect(popup.style.getPropertyValue('--gg-sheet-enter-from')).toBe('713px')
  expect(animate).not.toHaveBeenCalled()

  offsetTop = 79
  await h.render(createNode(Follower, { element: popup, height: 527, top: 0 }))
  expect(animate).not.toHaveBeenCalled()

  offsetTop = 126
  await h.render(createNode(Follower, { element: popup, height: 839, top: 0 }))
  expect(animate).toHaveBeenCalledOnce()
  expect(animate.mock.contexts[0]).toBe(layer)
  expect(animate.mock.calls[0]).toEqual([
    [{ translate: '0 -47px' }, { translate: '0 0' }],
    { duration: 200, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
  ])

  // Rising again after 24 of the 47 pixels were travelled: the glide stops and the box lands, no second mover.
  progress = 24 / 47
  offsetTop = 79
  await h.render(createNode(Follower, { element: popup, height: 527, top: 0 }))
  expect(cancel).toHaveBeenCalledOnce()
  expect(animate).toHaveBeenCalledOnce()
  // Falling once more starts from the landed box, not from the abandoned glide.
  offsetTop = 126
  await h.render(createNode(Follower, { element: popup, height: 839, top: 0 }))
  expect(animate.mock.calls[1][0]).toEqual([{ translate: '0 -47px' }, { translate: '0 0' }])
  layer.remove()
})

// The entrance slides from below; a keyboard rising before it is over ends the WebView above the rest of the slide, so the
// sheet's bottom would be drawn nowhere until the slide ended (#5494 diagE2-newgroup). Rising ends the popup's own entrance
// and nothing else; falling leaves it running.
it('a rising keyboard ends the sheet entrance; a falling one leaves it', async () => {
  h = createReactHarness()
  const popup = document.createElement('div')
  let offsetTop = 126
  Object.defineProperty(popup, 'offsetTop', { get: () => offsetTop })
  Object.defineProperty(popup, 'offsetHeight', { value: 713 })
  const layer = document.body.appendChild(document.createElement('div'))
  layer.animate = popup.animate = vi.fn().mockReturnValue({ cancel: vi.fn(), effect: null }) as unknown as typeof popup.animate
  const entrance = { animationName: 'gg-sheet-slide-up', finish: vi.fn() }
  const other = { animationName: 'gg-sheet-overlay-in', finish: vi.fn() }
  popup.getAnimations = () => [entrance, other] as unknown as Animation[]
  layer.append(popup)

  await h.render(createNode(Follower, { element: popup, height: 839, top: 0 }))
  expect(entrance.finish).not.toHaveBeenCalled()

  offsetTop = 79
  await h.render(createNode(Follower, { element: popup, height: 527, top: 0 }))
  expect(entrance.finish).toHaveBeenCalledOnce()
  expect(other.finish).not.toHaveBeenCalled()

  offsetTop = 126
  await h.render(createNode(Follower, { element: popup, height: 839, top: 0 }))
  expect(entrance.finish).toHaveBeenCalledOnce()
  layer.remove()
})
