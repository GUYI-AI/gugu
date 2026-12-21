// @vitest-environment jsdom
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'

// The spring is driven by hand: each onUpdate is one painted frame of the chat page sliding out to the right.
const spring = vi.hoisted(() => ({ onUpdate: (_value: number) => {}, onComplete: () => {}, stop: vi.fn() }))
vi.mock('framer-motion', () => ({
  animate: (_from: number, _to: number, options: { onUpdate: (value: number) => void; onComplete: () => void }) => {
    spring.onUpdate = options.onUpdate
    spring.onComplete = options.onComplete
    return { stop: spring.stop }
  },
}))
const { sheetStack } = await import('../../../apps/desktop/src/components/ui/sheetStack')
const { installPhoneChatMotion } = await import('../../../apps/desktop/src/mobile/phoneChatMotion')

vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query }))
afterEach(() => { document.body.innerHTML = '' })

// The list under the chat gets its tab bar back when the chat leaves (onBack). The page is out of sight once less than a
// pixel of it is left on screen; waiting for the spring's sub-pixel tail kept the list on screen without its tab bar for
// ~0.5 s (owner 12-05).
it('back leaves the chat the frame its page is out of sight, not when the spring comes to rest', () => {
  const page = document.createElement('div'), underlay = document.createElement('div'), dim = document.createElement('div')
  Object.defineProperty(page, 'offsetWidth', { value: 400 })
  document.body.append(page, underlay, dim)
  const onBack = vi.fn()
  const controller = installPhoneChatMotion(page, () => [underlay], dim, () => ({ shown: true, covered: false, enabled: true, place: 'chat-1', onBack, over: null }), false)
  expect(controller.back()).toBe(true)
  spring.onUpdate(250)
  spring.onUpdate(398.9)
  expect(onBack).not.toHaveBeenCalled()
  spring.onUpdate(399.2)
  expect(onBack).toHaveBeenCalledOnce()
  controller.destroy()
})

// owner 12-20: one back, one owner. What is open over the page and closes onto it goes first, also where the page itself
// has nowhere to slide (`enabled`: another conversation under this one); a sheet over both goes before it.
it('gives a back to what is open over the page, from its first step to its end', () => {
  const page = document.createElement('div'), underlay = document.createElement('div'), dim = document.createElement('div')
  Object.defineProperty(page, 'offsetWidth', { value: 400 })
  document.body.append(page, underlay, dim)
  const onBack = vi.fn(), over = { follow: vi.fn(), close: vi.fn() }
  let state = { shown: true, covered: false, enabled: false, place: 'topic', onBack, over: over as typeof over | null }
  const controller = installPhoneChatMotion(page, () => [underlay], dim, () => state, false)
  const back = (phase: string, progress = 0) => window.dispatchEvent(new CustomEvent('gugu:native-back-progress', { detail: { phase, progress } }))
  const told = () => [over.follow.mock.calls.splice(0).map(([dx]) => dx), over.close.mock.calls.splice(0).length]
  back('started'); back('progressed', 0.25); back('cancelled')
  expect(told()).toEqual([[0, 100, null], 0])
  back('started'); back('progressed', 0.5)
  expect(controller.back()).toBe(true)
  expect(told(), 'it goes on from where the finger left it').toEqual([[0, 200], 1])
  expect(controller.back(), 'the back key').toBe(true)
  expect(told()).toEqual([[], 1])
  expect([page.getAttribute('style'), page.hasAttribute('data-sliding'), onBack.mock.calls.length]).toEqual([null, false, 0])

  state = { ...state, covered: true }
  back('started'); back('progressed', 0.5)
  expect([controller.back(), told()]).toEqual([false, [[], 0]])
  state = { ...state, covered: false }
  sheetStack.push(Symbol('a sheet'))
  back('started'); back('progressed', 0.5)
  expect([controller.back(), told()]).toEqual([false, [[], 0]])
  sheetStack.pop()
  state = { ...state, enabled: true, over: null }
  back('started'); back('progressed', 0.5)
  expect(page.style.transform).toBe('translateX(200px)')
  controller.destroy()
})

const overPage = () => {
  const page = document.createElement('div'), dim = document.createElement('div')
  Object.defineProperty(page, 'offsetWidth', { value: 400 })
  document.body.append(page, dim)
  const over = { follow: vi.fn(), close: vi.fn() }
  const controller = installPhoneChatMotion(page, () => [], dim, () => ({ shown: true, covered: false, enabled: true, place: 'topic', onBack: vi.fn(), over }), false)
  onTestFinished(controller.destroy)
  return { page, over, controller, back: (phase: string, progress = 0) => window.dispatchEvent(new CustomEvent('gugu:native-back-progress', { detail: { phase, progress } })) }
}

it('leaves a page on its way in to arrive when what is open over it is closed or pulled', () => {
  const { page, over, controller, back } = overPage()
  controller.open()
  spring.onUpdate(250)
  back('started'); back('progressed', 0.25)
  expect([page.style.transform, over.follow.mock.calls]).toEqual(['translateX(250px)', [[0], [100]]])
  expect(controller.back()).toBe(true)
  controller.placed()
  expect([page.style.transform, over.close.mock.calls.length]).toEqual(['translateX(250px)', 1])
  back('started')
  spring.onUpdate(40); spring.onComplete()
  expect([page.style.transform, page.hasAttribute('data-sliding')]).toEqual(['', false])
  back('progressed', 0.5)
  expect(over.follow, 'still held once the page is there').toHaveBeenLastCalledWith(200)
})

it('holds what is open over the page with reduced motion too, without moving it', () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: true, media: query }))
  onTestFinished(() => { vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query })) })
  const { over, back } = overPage()
  back('started'); back('progressed', 0.5); back('cancelled')
  expect(over.follow.mock.calls).toEqual([[0], [0], [null]])
})

it('puts back what it holds when a sheet that came meanwhile takes the completed back', async () => {
  const { over, back } = overPage()
  back('started'); back('progressed', 0.5)
  const sheet = Symbol('a sheet'); sheetStack.push(sheet)
  onTestFinished(() => { if (sheetStack.includes(sheet)) sheetStack.splice(sheetStack.indexOf(sheet), 1) })
  window.dispatchEvent(new CustomEvent('gugu:native-back'))
  await Promise.resolve()
  expect([over.follow.mock.calls, over.close.mock.calls.length]).toEqual([[[0], [200], [null]], 0])
})

it('goes on with the page it has when what is over it can be closed onto it only meanwhile', () => {
  const page = document.createElement('div'), dim = document.createElement('div')
  Object.defineProperty(page, 'offsetWidth', { value: 400 })
  document.body.append(page, dim)
  const onBack = vi.fn(), layer = { follow: vi.fn(), close: vi.fn() }
  let over: typeof layer | null = null
  const controller = installPhoneChatMotion(page, () => [], dim, () => ({ shown: true, covered: false, enabled: true, place: 'topic', onBack, over }), false)
  onTestFinished(controller.destroy)
  for (const detail of [{ phase: 'started', progress: 0 }, { phase: 'progressed', progress: 0.5 }]) window.dispatchEvent(new CustomEvent('gugu:native-back-progress', { detail }))
  over = layer
  expect(controller.back()).toBe(true)
  spring.onUpdate(250)
  expect(controller.back(), 'a second press while it leaves').toBe(true)
  expect([page.style.transform, layer.close.mock.calls.length]).toEqual(['translateX(250px)', 0])
  spring.onUpdate(399.2)
  expect([onBack.mock.calls.length, layer.follow.mock.calls.length]).toEqual([1, 0])
})
