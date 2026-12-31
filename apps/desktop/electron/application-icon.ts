import { join } from 'node:path'
import { app, ipcMain, type BrowserWindow } from 'electron'
import { applicationIconId, APPLICATION_ICON_CHANNEL } from '../shared/application-icon'
import { applyMacApplicationIcon } from './application-icon-mac'
import { applyWindowsApplicationIcon, rememberedWindowsApplicationIcon } from './application-icon-windows'
import { createLogger } from './lib/logger'

/** Only the process that owns the desktop window changes the installed app's appearance. */
export async function applyDesktopApplicationIcon(requested?: unknown): Promise<void> {
  try {
    // Startup asks for nothing yet: Windows repeats the last choice until the account answers.
    const startup = requested === undefined && process.platform === 'win32'
    const id = applicationIconId(startup ? rememberedWindowsApplicationIcon() : requested)
    const assets = join(process.resourcesPath, 'application-icons')
    if (process.platform === 'win32') await applyWindowsApplicationIcon(id, assets)
    if (process.platform === 'darwin') await applyMacApplicationIcon(id, assets)
  } catch (error) {
    createLogger('application-icon').error({ err: error }, 'Could not apply the application icon')
  }
}

// Only the signed-in shell can choose among the native resources compiled into this build.
export function registerApplicationIcon(main: () => BrowserWindow | null): void {
  ipcMain.handle(APPLICATION_ICON_CHANNEL, (event, requested: unknown) => {
    const window = main()
    if (!window || window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame
      || !event.senderFrame?.url.startsWith('gugu-app://app/')) throw new Error('Expected the main application page')
    if (app.isPackaged) return applyDesktopApplicationIcon(requested)
  })
}
