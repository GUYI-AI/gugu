import { app } from 'electron'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { windowControlsPath } from './foundation/mac-native'

type MacControls = { setApplicationIcon(id: string): void }

export async function applyMacApplicationIcon(id: string, assetDirectory: string): Promise<void> {
  if (!app.isPackaged || !app.isReady() || process.platform !== 'darwin') {
    throw new Error('Dock icons require a running packaged macOS app')
  }
  if (resolve(assetDirectory) !== join(process.resourcesPath, 'application-icons')) {
    throw new Error('Dock icons must be in the application bundle')
  }
  const controls = createRequire(import.meta.url)(windowControlsPath(app)) as MacControls
  controls.setApplicationIcon(id)
}
