import { beforeEach, describe, expect, it, vi } from 'vitest'

describe('account serving', () => {
  beforeEach(() => { vi.resetModules() })

  it('settles once with what the process reported', async () => {
    const { accountServing, markAccountServing } = await import('../../../../apps/desktop/electron/account-ready')
    const serving = accountServing()
    markAccountServing({ ready: true, socket: '/run/pty-attach.sock' })
    await expect(serving).resolves.toEqual({ ready: true, socket: '/run/pty-attach.sock' })
    expect(() => markAccountServing({ ready: false, error: 'late' })).toThrow('already reported')
  })

  // The socket can be open before the device row is known: the row is reported when it is, also to a sink set later.
  it('reports the device row apart from serving, whenever it becomes known', async () => {
    const { onAccountDevice, reportAccountDevice } = await import('../../../../apps/desktop/electron/account-ready')
    reportAccountDevice('device-a')
    const seen: string[] = []
    onAccountDevice((deviceId) => seen.push(deviceId))
    reportAccountDevice('device-b')
    expect(seen).toEqual(['device-a', 'device-b'])
  })
})
