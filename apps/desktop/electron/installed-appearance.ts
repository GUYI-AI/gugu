import { app, nativeImage, type NativeImage } from 'electron'
import { resolve } from 'node:path'
import { createLogger } from './lib/logger'
import { loadNativeControls } from './mac-sidebar-window-controls'
import { macLook, windowsLook } from './installed-look'

export type InstalledAppearance = { name: string; icon: NativeImage }

function controls() {
  const host = loadNativeControls()
  if (!host) throw new Error('The native icon helper is unavailable')
  return host
}

export function installedAppearance(tier: string): InstalledAppearance | null {
  if (!app.isPackaged || tier !== 'production') return null
  try {
    const look = process.platform === 'darwin'
      ? macLook(resolve(process.resourcesPath, '../..'), app.getPath('appData'), app.getName(), app.getVersion(), controls)
      : process.platform === 'win32' && process.env.LOCALAPPDATA ? windowsLook(process.env.LOCALAPPDATA) : null
    if (!look) return null
    const image = nativeImage.createFromPath(look.icon)
    if (image.isEmpty()) throw new Error('Could not decode the installed icon')
    if (process.platform === 'darwin') app.dock?.setIcon(image)
    return { name: look.name, icon: image }
  } catch (error) {
    createLogger('installed-appearance').warn({ error }, 'Could not apply the installed appearance')
    return null
  }
}
