// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EmdashSessionFrame } from '@/components/sessionpage/EmdashSessionFrame'
import { createNode, createReactHarness, waitForCondition } from '../../../support/testHarness'

vi.mock('@/platform', () => ({ platform: { kind: 'electron' } }))
const pageEntry = vi.hoisted(() => ({
  mountSessionPage: vi.fn<() => Promise<void>>(),
  unmountSessionPage: vi.fn<() => void>(),
}))
vi.mock('@/components/sessionpage/importSessionEntry', () => ({
  importSessionEntry: async () => { window.__EMDASH_SESSION_PAGE__ = pageEntry },
}))

const mount = () => (window as Window & { __EMDASH_MOUNT__?: HTMLElement }).__EMDASH_MOUNT__
function draw(text: string) {
  const node = document.createElement('div')
  node.textContent = text
  mount()?.appendChild(node)
}

let ui: ReturnType<typeof createReactHarness>
beforeEach(() => {
  ui = createReactHarness()
  pageEntry.mountSessionPage.mockReset()
  pageEntry.unmountSessionPage.mockReset()
  pageEntry.unmountSessionPage.mockImplementation(() => { mount()?.replaceChildren() })
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true, status: 200,
    text: async () => '<script type="module" src="./assets/session-frame-fixture.js"></script>',
  })))
})
afterEach(async () => {
  await ui.render(null)
  ui.cleanup()
  vi.unstubAllGlobals()
  delete window.__EMDASH_SESSION_PAGE__
  delete (window as Window & { __EMDASH_MOUNT__?: HTMLElement }).__EMDASH_MOUNT__
})

const renderFrame = () => ui.render(createNode(EmdashSessionFrame))
const loader = () => ui.container.querySelector('.gg-session-frame-loading')

it('removes the loading placeholder and reports the cause when the embedded page fails to mount', async () => {
  const pending = Promise.withResolvers<void>()
  pageEntry.mountSessionPage.mockReturnValueOnce(pending.promise)
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  await renderFrame()
  await waitForCondition(() => pageEntry.mountSessionPage.mock.calls.length === 1, 'embedded page started')
  expect(loader()).not.toBeNull()

  const failure = new Error('controlled embedded page failure')
  await act(async () => { pending.reject(failure) })
  await waitForCondition(() => ui.container.querySelector('[role="alert"]') !== null, 'embedded page error card')
  expect(loader()).toBeNull()
  expect(logged.mock.calls.some((args) => args.includes(failure))).toBe(true)
})

it('unmounts a restoring page before the replacement frame mounts its new page', async () => {
  const pending = Promise.withResolvers<void>()
  pageEntry.mountSessionPage
    .mockImplementationOnce(async () => { await pending.promise; draw('First page') })
    .mockImplementationOnce(async () => { draw('Replacement page') })
  await renderFrame()
  await waitForCondition(() => pageEntry.mountSessionPage.mock.calls.length === 1, 'first page started')

  try {
    await ui.render(null)
    await renderFrame()
    expect(pageEntry.mountSessionPage).toHaveBeenCalledTimes(1)
    expect(pageEntry.unmountSessionPage).not.toHaveBeenCalled()
  } finally {
    await act(async () => { pending.resolve() })
  }

  await waitForCondition(() => mount()?.textContent === 'Replacement page' && !loader(), 'replacement page rendered')
  expect(pageEntry.unmountSessionPage).toHaveBeenCalledTimes(1)
  expect(pageEntry.unmountSessionPage.mock.invocationCallOrder[0]!)
    .toBeLessThan(pageEntry.mountSessionPage.mock.invocationCallOrder[1]!)
})
