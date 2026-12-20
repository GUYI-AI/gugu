import { afterEach, describe, expect, it, vi } from 'vitest'
import { createVaultPulling } from '../../../apps/desktop/electron/password-vault/pulling'
import type { VaultSync } from '../../../apps/desktop/electron/password-vault/sync'

// The notification's copy comes from the host locale, which a unit test does not install.
vi.mock('../../../apps/desktop/electron/host-locale-store', () => ({ hostCopy: () => ({ passwordVault: { pullTitle: 'title', pullNewDevice: 'device', pullBody: 'body' } }) }))

afterEach(() => vi.useRealTimers())
function fixture(view: ReturnType<VaultSync['view']> = { state: 'off' }, presence: 'active' | 'idle' | 'locked' = 'active') {
  vi.useFakeTimers(); vi.setSystemTime(100_000)
  const sync: Pick<VaultSync, 'view' | 'refresh' | 'challenge' | 'dispose'> = {
    view: vi.fn(() => view),
    refresh: vi.fn(async () => ({ state: 'off' as const })), challenge: vi.fn(async () => ({ state: 'off' as const })),
    dispose: vi.fn(),
  }
  const controller = new AbortController()
  const hints: (() => void)[] = [], unsubscribed = vi.fn(async () => {})
  const changes = vi.fn(async (changed: () => void) => { hints.push(changed); return unsubscribed })
  const here: (() => void)[] = [], gone = vi.fn()
  const host = { presence: vi.fn(() => presence), notify: vi.fn(), changes, atMachine: vi.fn((listener: () => void) => { here.push(listener); return gone }) }
  const pull = createVaultPulling(sync, host, controller.signal)
  return { sync, controller, pull, hints, unsubscribed, here, gone, host }
}
describe('actual vault pulling timer exit proof', () => {
  it('now and soon cannot replace an admitted refresh with an already-completed empty run', async () => {
    const f = fixture(), held = Promise.withResolvers<Awaited<ReturnType<VaultSync['refresh']>>>()
    vi.mocked(f.sync.refresh).mockReturnValueOnce(held.promise)
    await vi.advanceTimersByTimeAsync(0)
    expect(f.sync.refresh).toHaveBeenCalledTimes(1)
    f.pull.now(); f.pull.soon(); await vi.advanceTimersByTimeAsync(0)
    let stopped = false
    f.controller.abort(); const stopping = f.pull.stop().then(() => { stopped = true })
    await vi.advanceTimersByTimeAsync(0); expect(stopped).toBe(false)
    held.resolve({ state: 'off' }); await stopping
    await vi.advanceTimersByTimeAsync(10_000)
    expect(f.sync.refresh).toHaveBeenCalledTimes(1)
    expect(stopped).toBe(true)
  })
  it('a pull in flight when stopped is waited for and never rescheduled', async () => {
    const f = fixture({ state: 'joining', code: '123456' } as never), held = Promise.withResolvers<Awaited<ReturnType<VaultSync['refresh']>>>()
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(f.sync.refresh).mockReturnValueOnce(held.promise)
    f.hints[0]!(); await vi.advanceTimersByTimeAsync(0)
    expect(f.sync.refresh).toHaveBeenCalledTimes(2)
    let stopped = false
    const stopping = f.pull.stop().then(() => { stopped = true })
    await vi.advanceTimersByTimeAsync(0); expect(stopped).toBe(false)
    held.resolve({ state: 'off' }); await stopping
    f.pull.now(); await vi.advanceTimersByTimeAsync(10_000)
    expect(f.sync.refresh).toHaveBeenCalledTimes(2)
    expect(f.gone).toHaveBeenCalledOnce()
  })
  it('asks nothing while nothing happens, and pulls on each change hint', async () => {
    const f = fixture()
    await vi.advanceTimersByTimeAsync(0)
    expect(f.sync.refresh).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(f.sync.refresh).toHaveBeenCalledTimes(1)
    f.hints[0]!(); await vi.advanceTimersByTimeAsync(0)
    expect(f.sync.refresh).toHaveBeenCalledTimes(2)
    f.controller.abort(); await vi.advanceTimersByTimeAsync(0)
    expect(f.unsubscribed).toHaveBeenCalledOnce()
  })
  it('a hint during a pull is answered after it, not dropped', async () => {
    const f = fixture(), held = Promise.withResolvers<Awaited<ReturnType<VaultSync['refresh']>>>()
    vi.mocked(f.sync.refresh).mockReturnValueOnce(held.promise)
    await vi.advanceTimersByTimeAsync(0)
    f.hints[0]!(); await vi.advanceTimersByTimeAsync(0)
    expect(f.sync.refresh).toHaveBeenCalledTimes(1)
    held.resolve({ state: 'off' }); await vi.advanceTimersByTimeAsync(0)
    expect(f.sync.refresh).toHaveBeenCalledTimes(2)
  })
  it('mid-handshake asks nothing on its own: each step of the other machine arrives as a hint', async () => {
    const f = fixture({ state: 'joining', code: '123456' } as never)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(f.sync.refresh).toHaveBeenCalledTimes(1)
    f.hints[0]!(); await vi.advanceTimersByTimeAsync(0)
    expect(f.sync.refresh).toHaveBeenCalledTimes(2)
  })
  it('a request is opened at once where the person is active, after its pause where idle, never while locked', async () => {
    const request = { state: 'ready', requests: [{ deviceId: 'other', label: 'Mac', stage: 'new' }] } as never
    const active = fixture(request, 'active')
    await vi.advanceTimersByTimeAsync(0)
    expect(active.sync.challenge).toHaveBeenCalledTimes(1)
    active.controller.abort()
    const idle = fixture(request, 'idle')
    await vi.advanceTimersByTimeAsync(7_000)
    expect(idle.sync.challenge).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(idle.sync.challenge).toHaveBeenCalledTimes(1)
    expect(idle.sync.refresh).toHaveBeenCalledTimes(1)
    idle.controller.abort()
    const locked = fixture(request, 'locked')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(locked.sync.challenge).not.toHaveBeenCalled()
    locked.host.presence.mockReturnValue('active')
    locked.here[0]!(); await vi.advanceTimersByTimeAsync(0)
    expect(locked.sync.challenge).toHaveBeenCalledTimes(1)
    expect(locked.sync.refresh).toHaveBeenCalledTimes(1)
    locked.controller.abort()
  })
  it('a request opened elsewhere is taken over when the person comes to this machine, not by looking again on a timer', async () => {
    const f = fixture({ state: 'ready', requests: [{ deviceId: 'other', label: 'Mac', stage: 'elsewhere' }] } as never, 'idle')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(f.sync.challenge).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    f.host.presence.mockReturnValue('active')
    f.here[0]!(); await vi.advanceTimersByTimeAsync(0)
    expect(f.sync.challenge).toHaveBeenCalledTimes(1)
    f.controller.abort()
  })
})
