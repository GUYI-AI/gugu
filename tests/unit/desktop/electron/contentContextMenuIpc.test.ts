import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron'
import { expect, it, vi } from 'vitest'
import { registerContentContextMenus, showContentContextMenu } from '../../../../apps/desktop/electron/session/main/core/context-menu/content-context-menu'
import type { RpcRouter } from '../../../../apps/desktop/electron/session/main/rpc'
import { createRPCClient } from '../../../../apps/desktop/src/session/shared/lib/ipc/rpc'

it('dispatches a typed content menu action through the original sender-scoped handler', async () => {
  const handle = vi.fn<IpcMain['handle']>()
  registerContentContextMenus({ handle } as unknown as IpcMain)
  const [channel, onRequest] = handle.mock.calls[0]
  const sender = {
    isDestroyed: () => false, on: vi.fn(), send: vi.fn(), setIgnoreMenuShortcuts: vi.fn(),
  }
  const window = { webContents: sender } as unknown as BrowserWindow
  const click = vi.fn()
  const close = vi.fn()
  showContentContextMenu([{ id: 'copy', label: 'Copy', click }], { window, x: 0, y: 0 }, close)
  const [eventName, menu] = sender.send.mock.calls[0]
  expect(eventName).toBe('content-context-menu:open')

  const invoke = vi.fn(async (name: string, ...args: unknown[]) => {
    expect(name).toBe(channel)
    return onRequest({ sender } as unknown as IpcMainInvokeEvent, ...args)
  })
  const rpc = createRPCClient<RpcRouter<'desktop'>>(invoke)
  await expect(rpc['content-context-menu:action']({ requestId: 'stale', actionId: 'copy' })).resolves.toBeUndefined()
  expect(click).not.toHaveBeenCalled()
  const request = { requestId: menu.requestId, actionId: 'copy' }
  await expect(rpc['content-context-menu:action'](request)).resolves.toBeUndefined()
  expect(invoke).toHaveBeenLastCalledWith('content-context-menu:action', request)
  expect(click).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
  expect(sender.setIgnoreMenuShortcuts.mock.calls).toEqual([[true], [false]])
})
