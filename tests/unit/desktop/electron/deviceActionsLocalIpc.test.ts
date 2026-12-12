import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { expect, it, vi } from 'vitest'
import { createDeviceActionsRuntime } from '../../../../apps/desktop/electron/device-actions/runtime'
import type { RpcRouter } from '../../../../apps/desktop/electron/session/main/rpc'
import { createRPCClient } from '../../../../apps/desktop/src/session/shared/lib/ipc/rpc'

it('keeps the local device action requests and their result shapes', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'gugu-device-actions-test-'))
  const openSystemSettings = vi.fn(async () => undefined)
  const runtime = createDeviceActionsRuntime({
    userData, deviceId: async () => 'desktop', platform: 'linux', serverMode: true, isPackaged: false, nativeDir: null,
    deps: {} as Parameters<typeof createDeviceActionsRuntime>[0]['deps'],
    openSystemSettings, log: { info: vi.fn(), warn: vi.fn() },
  })
  try {
    const handle = vi.fn<IpcMain['handle']>()
    runtime.registerIpc({ handle } as unknown as IpcMain, () => [])
    const handlers = new Map(handle.mock.calls)
    const invoke = vi.fn(async (channel: string, ...args: unknown[]) => handlers.get(channel)!({} as IpcMainInvokeEvent, ...args))
    const rpc = createRPCClient<RpcRouter<'desktop'>>(invoke)

    await expect(rpc['device-actions:connect']('missing')).resolves.toMatchObject({ ok: false, code: 'unknown_group' })
    const url = 'ms-settings:privacy'
    await expect(rpc['device-actions:open-system-settings'](url)).resolves.toBe(true)
    await expect(rpc['device-actions:open-system-settings']('https://example.test')).resolves.toBe(false)
    expect(openSystemSettings).toHaveBeenCalledExactlyOnceWith(url)
    expect(invoke.mock.calls).toEqual([
      ['device-actions:connect', 'missing'],
      ['device-actions:open-system-settings', url], ['device-actions:open-system-settings', 'https://example.test'],
    ])
  } finally {
    runtime.dispose()
    rmSync(userData, { recursive: true, force: true })
  }
})
