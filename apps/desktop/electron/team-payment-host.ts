import { handleIpc } from '@gugu/core/shared/ipcError'
import { app, ipcMain, type BrowserWindow } from 'electron'
import type { RuntimeAuthProvider } from '@gugu/core'
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
import { egress } from '@gugu/core/shared/egress'
import { createLogger } from './lib/logger'
import { createTeamPaymentCheckout } from './team-payment-checkout'
import { openTeamPaymentWindow } from './team-payment-window'

export function registerTeamPaymentHost({ auth, getWindow, title }: {
  auth: RuntimeAuthProvider['getAuth']
  getWindow: () => BrowserWindow | null
  title: () => string
}) {
  const teamPaymentCheckout = createTeamPaymentCheckout({
    auth, url: getSupabaseUrl, anonKey: getSupabaseAnonKey, fetch: egress.fetch,
    open: input => {
      const mainWindow = getWindow()
      if (!mainWindow || mainWindow.isDestroyed()) throw new Error('TEAM_PAYMENT_WINDOW_UNAVAILABLE')
      return openTeamPaymentWindow(mainWindow, title(), input)
    },
    report: error => createLogger('team/payment').warn({ error: String(error) }, 'Team payment browser failed'),
  })
  handleIpc(ipcMain, 'team-payment:open', (event, input: unknown) => {
    const window = getWindow()
    if (!window || window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame)
      return { ok: false, error: { code: 'forbidden' } }
    return teamPaymentCheckout.request(input)
  })
  app.on('before-quit', () => teamPaymentCheckout.close())
  return teamPaymentCheckout
}
