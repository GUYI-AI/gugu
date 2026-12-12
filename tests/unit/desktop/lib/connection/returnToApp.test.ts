// @vitest-environment jsdom
import { notifyManager } from '@tanstack/react-query'
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { freshLink } from '../../../../support/freshLink'
import { createReactHarness } from '../../../../support/testHarness'

/**
 * followConnection hears the host and the person for the whole document: leaving and coming back (main.ts
 * @@@app-presence: switching between Gugu's windows is no leaving) is told on (link.appReturned) and reads no model by
 * itself, nor does being focused or told again that the person is here; the OS, and the main process's answers, reach the link.
 */
type Heard = { presence: ((present: boolean) => void) | null; foreground: (() => void) | null; answered: ((served: boolean) => void) | null }
const host = vi.hoisted(() => ({ presence: null, foreground: null, answered: null }) as Heard)
vi.mock('../../../../../apps/desktop/src/platform', () => ({
  platform: {
    subscribeAppPresence: (listener: (present: boolean) => void) => { host.presence = listener; listener(true); return () => {} },
    subscribeAppActive: () => { throw new Error('the presence answer comes first') },
    subscribeAppForeground: (listener: () => void) => { host.foreground = listener; return () => {} },
    subscribeHostCloudAnswers: (listener: (served: boolean) => void) => { host.answered = listener; return () => {} },
  },
}))
vi.mock('../../../../../apps/desktop/src/lib/supabase', async () => {
  const { RealtimeClient } = await import('@supabase/supabase-js')
  return { dataClient: { realtime: new RealtimeClient('wss://backend.test/realtime/v1', { params: { apikey: 'anon' } }) } }
})

const status = vi.hoisted(() => vi.fn(async () => ({ provider: 'missing', supported: true, phase: 'idle', selected: 'builtin' })))
vi.mock('@renderer/features/apps/apps-location', () => ({ openAppsLocation: vi.fn() }))
vi.mock('@renderer/lib/ipc', () => ({ rpc: { browser: { kernelStatus: status } } }))

const { followConnection } = await import('../../../../../apps/desktop/src/lib/connection')
const { link } = await import('../../../../../apps/desktop/src/lib/connection/link')
const rm = await import('../../../../../apps/desktop/src/lib/replica')

const settle = async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve() }
followConnection()
followConnection() // once however often it is asked

beforeEach(() => {
  freshLink()
  notifyManager.setScheduler((callback) => { callback() })
  rm.followRendererSession('SIGNED_IN', 'alice')
})
afterEach(() => { vi.restoreAllMocks(); rm.queryClient.clear() })

describe('a return to the app', () => {
  it('a return between browser kernel polls neither reads nor resets the 500 ms cadence', async () => {
    const { BrowserKernelSettingsConnected } = await import('@renderer/features/settings/components/BrowserKernelSettingsConnected')
    const harness = createReactHarness()
    status.mockClear()
    const returned = vi.fn()
    const off = link.onReturn(returned)
    vi.useFakeTimers()
    const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    try {
      await harness.render(createElement(BrowserKernelSettingsConnected))
      await tick(250)
      expect(status).toHaveBeenCalledTimes(1)
      await act(async () => { host.presence!(false); host.presence!(true); host.foreground!() })
      expect(returned).toHaveBeenCalled()
      await tick(249)
      expect(status).toHaveBeenCalledTimes(1)
      await tick(1)
      expect(status).toHaveBeenCalledTimes(2)
    } finally { off(); harness.cleanup({ keepReads: true }); vi.useRealTimers() }
  })

  it('left and came back, focused, or told again that the person is here: nothing is read', async () => {
    const reads = vi.fn(async () => 'v')
    const model = rm.replica({ name: 'test-return-once', scope: 'account', read: reads })
    function Probe() { rm.useReplica(model, []); return null }
    const harness = createReactHarness()
    await harness.render(createElement(Probe)); await settle()
    expect(reads).toHaveBeenCalledTimes(1)
    host.presence?.(false); await settle()
    expect(reads).toHaveBeenCalledTimes(1)
    host.presence?.(true); await settle()
    expect(reads).toHaveBeenCalledTimes(1)
    host.presence?.(true); host.foreground?.()
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true })); await settle()
    expect(reads).toHaveBeenCalledTimes(1)
    harness.cleanup({ keepReads: true })
  })
})

it('a desktop window may be looked at while the person is in another app: somebody waits for the link all the same', () => {
  host.presence?.(false)
  expect(link.waitedFor()).toBe(true)
  host.presence?.(true)
})

describe('what the host says about the link', () => {
  it('offline and online come from the OS; an answer to the main process is proof of the link too', () => {
    const back = vi.fn()
    const stop = link.onBack(back)
    window.dispatchEvent(new Event('offline'))
    expect(link.state()).toBe('down')
    window.dispatchEvent(new Event('online'))
    expect(back).toHaveBeenCalledTimes(1)
    window.dispatchEvent(new Event('offline'))
    const served = vi.fn(), stopServed = link.onServed(served)
    host.answered?.(false)
    expect(link.state()).toBe('up')
    expect(back).toHaveBeenCalledTimes(2)
    expect(served).not.toHaveBeenCalled()
    host.answered?.(true)
    expect(served).toHaveBeenCalledTimes(1)
    stop(); stopServed()
  })
})

describe('reads that wait for the link', () => {
  it('the OS never says online: one answered request lets them go in the same moment', async () => {
    const reads = vi.fn(async () => { if (link.state() === 'down') throw new Error('no network'); return 'v' })
    const model = rm.replica({ name: 'test-waits-for-link', scope: 'account', read: reads })
    function Probe() { rm.useReplica(model, []); return null }
    window.dispatchEvent(new Event('offline'))
    const harness = createReactHarness()
    await harness.render(createElement(Probe)); await settle()
    expect(reads).toHaveBeenCalledTimes(1) // somebody looks: sent once, and not answered
    link.request()('answered')
    expect(link.state()).toBe('up')
    await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(2))
    harness.cleanup({ keepReads: true })
  })

  it('the OS says nothing, but a request got no answer: they wait; in doubt only, a read goes and settles it', async () => {
    const reads = vi.fn(async () => 'v')
    const model = rm.replica({ name: 'test-in-doubt', scope: 'account', read: reads })
    link.request()('failed')
    expect(link.state()).toBe('down')
    void model.prefetch(); await settle()
    expect(reads).not.toHaveBeenCalled()
    link.socketOpened(); await settle()
    expect(reads).toHaveBeenCalledTimes(1)
    link.socketEnded(true, link.proofs())
    expect(link.state()).toBe('unknown')
    void model.prefetch(); await settle()
    expect(reads).toHaveBeenCalledTimes(2)
  })
})
