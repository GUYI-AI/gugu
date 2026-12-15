// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { createNode, createReactHarness } from '../../../support/testHarness'
import { useKeyboardFollow } from '../../../../apps/desktop/src/mobile/keyboardFollow'
import type { KeyboardMotion } from '../../../../apps/desktop/src/mobile/usePhoneViewport'

let h: ReturnType<typeof createReactHarness>
afterEach(() => { h?.cleanup() })
vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query }))

const layerOf = (element: HTMLElement) => element.parentElement

function Follower({ element, height, motion = null, layer = false }: { element: HTMLElement; height: number; motion?: KeyboardMotion | null; layer?: boolean }) {
  useKeyboardFollow(element, { viewportHeight: height, viewportOffsetTop: 0, inputFocused: false, keyboardVisible: null, keyboardMotion: motion },
    layer ? layerOf : undefined)
  return null
}

function box(offsetTop: () => number) {
  const element = document.createElement('div')
  Object.defineProperty(element, 'offsetTop', { get: offsetTop })
  element.style.setProperty('--mobile-motion-duration', '200ms')
  element.style.setProperty('--mobile-motion-ease', 'cubic-bezier(0.2, 0.8, 0.2, 1)')
  const cancel = vi.fn()
  let progress = 0
  const animate = vi.fn().mockReturnValue({ cancel, effect: { getComputedTiming: () => ({ progress }) } })
  const layer = document.body.appendChild(document.createElement('div'))
  element.animate = layer.animate = animate as unknown as typeof element.animate
  layer.append(element)
  return { element, layer, animate, cancel, travelled: (share: number) => { progress = share } }
}

// The shell ends where the keyboard will end in one step. Falling, the move is drawn on `translate`, from where the box
// was down to zero; layout keeps the final place (owner 12-05). Rising, the box lands and the keyboard rises over the
// page below it.
it('a falling keyboard glides the box down from where it was; a rising one lands it', async () => {
  h = createReactHarness()
  let offsetTop = 126
  const { element, layer, animate, cancel, travelled } = box(() => offsetTop)

  await h.render(createNode(Follower, { element, height: 839, layer: true }))
  expect(animate).not.toHaveBeenCalled()

  offsetTop = 79
  await h.render(createNode(Follower, { element, height: 527, layer: true }))
  expect(animate).not.toHaveBeenCalled()

  offsetTop = 126
  await h.render(createNode(Follower, { element, height: 839, layer: true }))
  expect(animate).toHaveBeenCalledOnce()
  expect(animate.mock.contexts[0]).toBe(layer)
  expect(animate.mock.calls[0]).toEqual([
    [{ translate: '0 -47px' }, { translate: '0 0' }],
    { duration: 200, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
  ])

  // Rising again after 24 of the 47 pixels were travelled: the glide stops and the box lands, no second mover.
  travelled(24 / 47)
  offsetTop = 79
  await h.render(createNode(Follower, { element, height: 527, layer: true }))
  expect(cancel).toHaveBeenCalledOnce()
  expect(animate).toHaveBeenCalledOnce()
  // Falling once more starts from the landed box, not from the abandoned glide.
  offsetTop = 126
  await h.render(createNode(Follower, { element, height: 839, layer: true }))
  expect(animate.mock.calls[1][0]).toEqual([{ translate: '0 -47px' }, { translate: '0 0' }])
  layer.remove()
})

// In the app the native shell says how the keyboard moves (@@@keyboard-told-to-page): the box goes down with it, on its
// duration and curve, and by itself unless a layer is named. A keyboard that does not move (no animation) moves nothing.
it('goes down with the keyboard the native shell reports, and not at all when it does not move', async () => {
  h = createReactHarness()
  let offsetTop = 700
  const { element, layer, animate } = box(() => offsetTop)
  const keyboard = { duration: 300, easing: 'linear(0, 0.6, 0.9, 1)' }

  await h.render(createNode(Follower, { element, height: 778 }))
  offsetTop = 360
  await h.render(createNode(Follower, { element, height: 416, motion: keyboard }))
  offsetTop = 700
  await h.render(createNode(Follower, { element, height: 778, motion: { ...keyboard } }))
  expect(animate).toHaveBeenCalledOnce()
  expect(animate.mock.contexts[0]).toBe(element)
  expect(animate.mock.calls[0]).toEqual([[{ translate: '0 -340px' }, { translate: '0 0' }], { duration: 300, easing: 'linear(0, 0.6, 0.9, 1)' }])

  offsetTop = 360
  await h.render(createNode(Follower, { element, height: 416, motion: { duration: 0, easing: 'linear' } }))
  offsetTop = 700
  await h.render(createNode(Follower, { element, height: 778, motion: { duration: 0, easing: 'linear' } }))
  expect(animate).toHaveBeenCalledOnce()
  layer.remove()
})
