// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'

// The spring is driven by hand: each onUpdate is one painted frame of the chat page sliding out to the right.
const spring = vi.hoisted(() => ({ onUpdate: (_value: number) => {}, onComplete: () => {}, stop: vi.fn() }))
vi.mock('framer-motion', () => ({
  animate: (_from: number, _to: number, options: { onUpdate: (value: number) => void; onComplete: () => void }) => {
    spring.onUpdate = options.onUpdate
    spring.onComplete = options.onComplete
    return { stop: spring.stop }
  },
}))
const { installPhoneChatMotion } = await import('../../../apps/desktop/src/mobile/phoneChatMotion')

window.matchMedia = ((query: string) => ({ matches: false, media: query })) as unknown as typeof window.matchMedia
afterEach(() => { document.body.innerHTML = '' })

// The list under the chat gets its tab bar back when the chat leaves (onBack). The page is out of sight once less than a
// pixel of it is left on screen; waiting for the spring's sub-pixel tail kept the list on screen without its tab bar for
// ~0.5 s (owner 12-05).
it('back leaves the chat the frame its page is out of sight, not when the spring comes to rest', () => {
  const page = document.createElement('div'), underlay = document.createElement('div'), dim = document.createElement('div')
  Object.defineProperty(page, 'offsetWidth', { value: 400 })
  document.body.append(page, underlay, dim)
  const onBack = vi.fn()
  const controller = installPhoneChatMotion(page, underlay, dim, () => ({ shown: true, enabled: true, place: 'chat-1', onBack }), false)
  expect(controller.back()).toBe(true)
  spring.onUpdate(250)
  spring.onUpdate(398.9)
  expect(onBack).not.toHaveBeenCalled()
  spring.onUpdate(399.2)
  expect(onBack).toHaveBeenCalledOnce()
  controller.destroy()
})
