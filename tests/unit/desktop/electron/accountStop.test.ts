import { beforeEach, describe, expect, it, vi } from 'vitest'

describe('account stop', () => {
  beforeEach(() => { vi.resetModules() })

  it('runs the provided stop when asked', async () => {
    const { provideAccountStop, stopAccountProcess } = await import('../../../../apps/desktop/electron/account-stop')
    const stop = vi.fn()
    provideAccountStop(stop)
    stopAccountProcess()
    expect(stop).toHaveBeenCalledOnce()
  })

  it('runs a stop asked for before main provided it, once it is provided', async () => {
    const { provideAccountStop, stopAccountProcess } = await import('../../../../apps/desktop/electron/account-stop')
    stopAccountProcess()
    const stop = vi.fn()
    provideAccountStop(stop)
    expect(stop).toHaveBeenCalledOnce()
  })

  it('is provided once', async () => {
    const { provideAccountStop } = await import('../../../../apps/desktop/electron/account-stop')
    provideAccountStop(() => undefined)
    expect(() => provideAccountStop(() => undefined)).toThrow('already provided')
  })
})
