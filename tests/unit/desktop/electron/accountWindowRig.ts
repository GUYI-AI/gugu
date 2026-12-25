// Accounts in their own processes, both ends over a real socket: the account process's attach server and the window's
// link manager (windowCalls.test.ts, deviceActionsAccountProcess.test.ts).
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, vi } from 'vitest'
import { serveAttachConnection } from '../../../../apps/desktop/electron/session/main/core/pty/attach/attach-server'
import { createDeviceLinkHost } from '../../../../apps/desktop/electron/server/device-link-host'
import { callWindow } from '../../../../apps/desktop/electron/server/window-calls'
import { registerSshLinkIpc } from '../../../../apps/desktop/electron/server/ssh-link-ipc'
import type { DeviceRpcHandlers } from '../../../../packages/core/src/cloud/deviceRpcResponder'

export const DEVICE = 'account-device'
// vitest.config.ts runs with no test timeout: a call that is never answered must fail its own case, not hang the job.
export const TIMEOUT = 5000
export const cleanups: (() => void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  // The account process hears the window's link go on its socket's close, however long this machine takes.
  await vi.waitFor(() => callWindow('act', {}).then(() => { throw new Error('a window link is still open') }, (error: { code?: string }) => {
    if (error.code !== 'window_absent') throw error
  }), { timeout: TIMEOUT })
})

export async function accountProcess(handlers: DeviceRpcHandlers = {}, answerApp?: Parameters<typeof createDeviceLinkHost>[0]['answerApp']) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'window-calls-'))
  const socketPath = path.join(dir, 'a.sock')
  const link = createDeviceLinkHost({ ...(answerApp ? { answerApp } : {}), userId: () => 'owner', createHandlers: () => ({ handlers, dispose: () => undefined }) })
  const sockets = new Set<net.Socket>()
  const server = net.createServer((socket) => {
    sockets.add(socket)
    serveAttachConnection(socket, { warn: () => undefined, link })
  })
  await new Promise<void>((resolve) => server.listen(socketPath, resolve))
  cleanups.push(() => { for (const socket of sockets) socket.destroy(); server.close(); fs.rmSync(dir, { recursive: true, force: true }) })
  return { socketPath, dropLinks: () => { for (const socket of sockets) socket.destroy() } }
}

export const ACCOUNT = 'account-a'

/** `shown`: the window shows this account process's account; `account`: which account process of this computer the link is. */
export function windowOf(socketPath: string, answerWindowCall?: (method: string, params: unknown, account: string) => Promise<unknown>,
  shown = () => true, account: () => string | null = () => ACCOUNT, accountLinkLost?: (account: string) => void) {
  const forwarded: unknown[] = []
  const links = registerSshLinkIpc({
    ipcMain: { handle: () => undefined } as never,
    getWindow: () => ({ isDestroyed: () => false, webContents: { send: (_channel: string, payload: unknown) => forwarded.push(payload) } }) as never,
    store: { list: () => [], onChange: () => () => undefined } as never,
    currentUserId: async () => 'owner',
    localAccountSocket: (deviceId) => (deviceId === DEVICE && shown() ? socketPath : null),
    localAccountOf: (deviceId) => (deviceId === DEVICE ? account() : null),
    ...(answerWindowCall ? { answerWindowCall } : {}),
    ...(accountLinkLost ? { accountLinkLost } : {}),
  })
  cleanups.push(() => links.closeAll())
  return { links, forwarded }
}
