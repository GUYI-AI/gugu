import { afterEach, describe, expect, it, vi } from 'vitest'
import { createVaultPulling } from '../../../apps/desktop/electron/password-vault/pulling'
import type { VaultSync } from '../../../apps/desktop/electron/password-vault/sync'

afterEach(() => vi.useRealTimers())
function fixture(view: ReturnType<VaultSync['view']> = { state: 'off' }) {
  vi.useFakeTimers(); vi.setSystemTime(100_000)
  const sync: Pick<VaultSync, 'view' | 'poll' | 'refresh' | 'challenge' | 'dispose'> = {
    view: vi.fn(() => view), poll: vi.fn(async () => false),
    refresh: vi.fn(async () => ({ state: 'off' as const })), challenge: vi.fn(async () => ({ state: 'off' as const })),
    dispose: vi.fn(),
  }
  const controller = new AbortController()
  const hints: (() => void)[] = [], unsubscribed = vi.fn()
  const changes = vi.fn(async (changed: () => void) => { hints.push(changed); return unsubscribed })
  const pull = createVaultPulling(sync, { presence: () => 'active', notify: vi.fn(), changes }, controller.signal)
  return { sync, controller, pull, hints, unsubscribed }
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
  it('also preserves the in-flight cheap poll and never reschedules it after stop', async () => {
    const f = fixture({ state: 'joining', code: '123456' } as never), held = Promise.withResolvers<boolean>()
    await vi.advanceTimersByTimeAsync(0)
    vi.mocked(f.sync.poll).mockReturnValueOnce(held.promise)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(f.sync.poll).toHaveBeenCalledTimes(1)
    f.pull.now(); await vi.advanceTimersByTimeAsync(0)
    let stopped = false
    const stopping = f.pull.stop().then(() => { stopped = true })
    await vi.advanceTimersByTimeAsync(0); expect(stopped).toBe(false)
    held.resolve(false); await stopping
    f.pull.now(); await vi.advanceTimersByTimeAsync(10_000)
    expect(f.sync.poll).toHaveBeenCalledTimes(1)
    expect(f.sync.refresh).toHaveBeenCalledTimes(1)
  })
  it('asks nothing while nothing happens, and pulls on each change hint', async () => {
    const f = fixture()
    await vi.advanceTimersByTimeAsync(0)
    expect(f.sync.refresh).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(f.sync.poll).not.toHaveBeenCalled()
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
  it('asks every 3 seconds only mid-handshake; a request not opened yet is looked at again locally', async () => {
    const joining = fixture({ state: 'joining', code: '123456' } as never)
    await vi.advanceTimersByTimeAsync(9_000)
    expect(joining.sync.poll).toHaveBeenCalledTimes(3)
    joining.controller.abort()
    const waiting = fixture({ state: 'ready', requests: [{ deviceId: 'other', label: 'Mac', stage: 'elsewhere' }] } as never)
    await vi.advanceTimersByTimeAsync(9_000)
    expect(waiting.sync.poll).not.toHaveBeenCalled()
    expect(waiting.sync.challenge).toHaveBeenCalledTimes(3)
    waiting.controller.abort()
  })
})
