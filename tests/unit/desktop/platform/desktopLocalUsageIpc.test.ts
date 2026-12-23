// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LocalUsageRequest, LocalUsageSnapshot } from '@gugu/core/shared/usage/dailyUsage'
import { usageController } from '../../../../apps/desktop/electron/session/main/core/usage/controller'
import { electronPlatform } from '../../../../apps/desktop/src/platform/electron'
import { registerRPCRouter } from '../../../../apps/desktop/src/session/shared/lib/ipc/rpc'

const { build } = vi.hoisted(() => ({ build: vi.fn<(request: LocalUsageRequest) => Promise<LocalUsageSnapshot>>() }))
vi.mock('../../../../apps/desktop/electron/session/main/core/usage/build-local-usage-snapshot', () => ({
  buildLocalUsageSnapshot: build,
}))

function connectLocalPreload() {
  const sender = { id: 1 }
  const handlers = new Map<string, (event: { sender: typeof sender }, ...args: unknown[]) => unknown>()
  registerRPCRouter({ usage: usageController }, { handle: (name, handler) => handlers.set(name, handler) })
  const bridge = {
    invoke: vi.fn(async function (this: unknown, name: string, ...args: unknown[]) {
      expect(this).toBe(bridge)
      return handlers.get(name)!({ sender }, ...args)
    }),
    eventOn: vi.fn(() => () => {}),
  }
  vi.stubGlobal('electronAPI', bridge)
  return bridge.invoke
}

afterEach(() => {
  vi.unstubAllGlobals()
  build.mockReset()
})

describe('desktop usage IPC', () => {
  const range = { from: '2026-11-01', to: '2026-11-02' }

  it('calls the main route with the original argument and returns its snapshot', async () => {
    const invoke = connectLocalPreload()
    const snapshot = { ...range, engines: [], device: [] }
    build.mockResolvedValue(snapshot)

    await expect(electronPlatform.getLocalUsageSnapshot!(range)).resolves.toBe(snapshot)
    expect(invoke.mock.calls).toEqual([['usage.localDaily', range]])
    expect(invoke.mock.calls[0][1]).toBe(range)
    expect(build).toHaveBeenCalledWith(range)
  })

  it('preserves a main rejection and the failure when the local bridge is unavailable', async () => {
    connectLocalPreload()
    const failure = new Error('usage store unavailable')
    build.mockRejectedValue(failure)
    await expect(electronPlatform.getLocalUsageSnapshot!(range)).rejects.toBe(failure)

    vi.unstubAllGlobals()
    await expect(electronPlatform.getLocalUsageSnapshot!(range)).rejects.toThrow('Local usage snapshot')
  })
})
