import { beforeEach, describe, expect, it, vi } from 'vitest'

describe('account serving', () => {
  beforeEach(() => { vi.resetModules() })

  it('settles once with what the process reported', async () => {
    const { accountServing, markAccountServing } = await import('../../../../apps/desktop/electron/account-ready')
    const serving = accountServing()
    markAccountServing({ ready: true, socket: '/run/pty-attach.sock', deviceId: 'device-a' })
    await expect(serving).resolves.toEqual({ ready: true, socket: '/run/pty-attach.sock', deviceId: 'device-a' })
    expect(() => markAccountServing({ ready: false, error: 'late' })).toThrow('already reported')
  })
})
