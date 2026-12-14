// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createNode, createReactHarness } from '../../../support/testHarness'

const entry = vi.hoisted(() => vi.fn())
vi.mock('@/platform', () => ({ platform: { kind: 'electron' } }))
vi.mock('@/components/sessionpage/importSessionEntry', () => ({ importSessionEntry: entry }))

const mounted = vi.fn(async () => {})
const manifest = vi.fn(async () => ({
  ok: true,
  text: async () => '<link rel="stylesheet" href="./a.css"><link rel="stylesheet" href="./b.css"><script type="module" src="./entry.js"></script>',
}))
const sheets = () => [...document.querySelectorAll<HTMLLinkElement>('link[data-sessionpage-css]')]
let ui: ReturnType<typeof createReactHarness>
beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  vi.stubGlobal('fetch', manifest)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  ui = createReactHarness()
  window.__EMDASH_SESSION_PAGE__ = { mountSessionPage: mounted, unmountSessionPage() {} }
})
afterEach(async () => {
  await ui.render(null)
  ui.cleanup()
  document.querySelectorAll('[data-sessionpage-css],[data-emdash-module-preload],[data-gugu-skin]').forEach(n => n.remove())
  delete window.__EMDASH_SESSION_PAGE__
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it.each(['manifest', 'entry'])('recovers the session %s on the next mount', async stage => {
  const failure = new Error(stage)
  if (stage === 'manifest') manifest.mockRejectedValueOnce(failure)
  else entry.mockRejectedValueOnce(failure)
  const { EmdashSessionFrame } = await import('@/components/sessionpage/EmdashSessionFrame')
  await ui.render(createNode(EmdashSessionFrame))
  expect(ui.container.querySelector('[role="alert"]')).not.toBeNull()
  expect(mounted).not.toHaveBeenCalled()
  await ui.render(null)
  await ui.render(createNode(EmdashSessionFrame))
  expect(mounted).toHaveBeenCalledOnce()
  expect(stage === 'manifest' ? manifest : entry).toHaveBeenCalledTimes(2)
  expect(document.querySelectorAll('[data-gugu-skin]')).toHaveLength(1)
})

it('replaces only failed session CSS in order and waits for the other in-flight sheet', async () => {
  vi.stubEnv('DEV', false)
  entry.mockRejectedValueOnce(new Error('entry unavailable'))
  const { EmdashSessionFrame } = await import('@/components/sessionpage/EmdashSessionFrame')
  await ui.render(createNode(EmdashSessionFrame))
  expect(sheets()).toHaveLength(2)
  const [failed, pending] = sheets()
  await act(async () => { failed!.dispatchEvent(new Event('error')) })
  expect(failed!.isConnected).toBe(false)
  await ui.render(null)
  await ui.render(createNode(EmdashSessionFrame))
  expect(sheets().map(n => n.href)).toEqual([failed!.href, pending!.href])
  expect(sheets()[1]).toBe(pending)
  await act(async () => { sheets()[0]!.dispatchEvent(new Event('load')) })
  expect(entry).not.toHaveBeenCalled()
  await act(async () => { pending!.dispatchEvent(new Event('load')) })
  expect(entry).toHaveBeenCalledOnce()
  await ui.render(null)
  await ui.render(createNode(EmdashSessionFrame))
  expect(mounted).toHaveBeenCalledOnce()
  expect(document.querySelectorAll('[data-gugu-skin]')).toHaveLength(1)
})
