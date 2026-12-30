import { join } from 'node:path'
import { currentApplicationIcon } from '../shared/application-icon'
import { applyMacApplicationIcon } from './application-icon-mac'
import { applyWindowsApplicationIcon } from './application-icon-windows'
import { createLogger } from './lib/logger'

/** Only the process that owns the desktop window changes the installed app's appearance. */
export async function applyDesktopApplicationIcon(): Promise<void> {
  try {
    const id = currentApplicationIcon()
    const assets = join(process.resourcesPath, 'application-icons')
    if (process.platform === 'win32') await applyWindowsApplicationIcon(id, assets)
    if (process.platform === 'darwin') await applyMacApplicationIcon(id, assets)
  } catch (error) {
    createLogger('application-icon').error({ err: error }, 'Could not apply the server application icon')
  }
}
