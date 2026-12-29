import { app, nativeImage, type NativeImage } from 'electron'
import { createLogger } from './lib/logger'
import { windowsLook } from './installed-look'

export type InstalledAppearance = { name: string; icon: NativeImage }

export function installedAppearance(tier: string): InstalledAppearance | null {
  if (!app.isPackaged || tier !== 'production' || !process.env.LOCALAPPDATA) return null
  try {
    const look = windowsLook(process.env.LOCALAPPDATA)
    if (!look) return null
    const image = nativeImage.createFromPath(look.icon)
    if (image.isEmpty()) throw new Error('Could not decode the installed icon')
    return { name: look.name, icon: image }
  } catch (error) {
    createLogger('installed-appearance').warn({ error }, 'Could not apply the installed appearance')
    return null
  }
}
