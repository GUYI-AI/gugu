import { describe, expect, it, vi } from 'vitest'
import { IdentityMigrationPause } from '../../apps/desktop/electron/account-identity-migration-pause'

function fixture() {
  let owner: string | null = 'A'
  const host = { owner: () => owner, pause: vi.fn(async (_owner: string) => {}), settle: vi.fn(async () => {}), resume: vi.fn(async (_owner: string) => {}) }
  return { host, guard: new IdentityMigrationPause(host), owner: (next: string | null) => { owner = next } }
}

describe('identity migration renderer recovery', () => {
  it('keeps a normal token refresh paused until migration finishes', async () => {
    const { host, guard } = fixture()
    await guard.prepare('A', 1)
    await guard.reconnected('A', 1)
    expect(host.resume).not.toHaveBeenCalled()
    await guard.finish('A')
    await guard.finish('A')
    expect(host.resume).toHaveBeenCalledExactlyOnceWith('A')
  })

  it('recovers the same human after a renderer reload without a restart', async () => {
    const { host, guard } = fixture()
    await guard.prepare('A', 1)
    await guard.reconnected('A', 2)
    expect(host.resume).toHaveBeenCalledExactlyOnceWith('A')
    await guard.prepare('A', 2)
    await guard.finish('A')
    expect(host.resume).toHaveBeenCalledTimes(2)
  })

  it('waits for preparation to drain before recovering the new document', async () => {
    const { host, guard } = fixture()
    let drained!: () => void
    host.pause.mockImplementationOnce(() => new Promise<void>(resolve => { drained = resolve }))
    const preparing = guard.prepare('A', 1)
    await Promise.resolve()
    const recovering = guard.reconnected('A', 2)
    expect(host.resume).not.toHaveBeenCalled()
    drained()
    await Promise.all([preparing, recovering])
    expect(host.settle).toHaveBeenCalledOnce()
    expect(host.resume).toHaveBeenCalledExactlyOnceWith('A')
  })

  it('does not resume the outgoing human after a different human connects', async () => {
    const { host, guard, owner } = fixture()
    await guard.prepare('A', 1)
    owner('B')
    await guard.reconnected('B', 2)
    await guard.finish('A')
    expect(host.resume).not.toHaveBeenCalled()
    await guard.prepare('B', 2)
    await guard.finish('B')
    expect(host.resume).toHaveBeenCalledExactlyOnceWith('B')
  })

  it('releases the pause when settlement fails', async () => {
    const { host, guard } = fixture()
    host.settle.mockRejectedValueOnce(new Error('Still settling'))
    await expect(guard.prepare('A', 1)).rejects.toThrow('Still settling')
    expect(host.resume).toHaveBeenCalledExactlyOnceWith('A')
    await guard.prepare('A', 1)
    await guard.finish('A')
    expect(host.resume).toHaveBeenCalledTimes(2)
  })
})
