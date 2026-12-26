import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'

// The installer owns the machine's shortcuts and icon. A team switch only changes the contents of a window.
export interface InstalledLook { name: string; icon: string }

export function windowsLook(local: string): InstalledLook | null {
  const dir = join(local, 'gugu-partner')
  if (!existsSync(dir)) return null
  const files = readdirSync(dir, { withFileTypes: true }).filter(f => f.isFile() && /^.+\.ico$/i.test(f.name))
  if (!files.length) return null
  if (files.length !== 1) throw new Error('Expected one distributor icon')
  return { name: files[0].name.slice(0, -4), icon: join(dir, files[0].name) }
}

type IconHost = { bundleIcon(): Buffer; restoreBundleIcon(png: Buffer): boolean }

/**
 * Finder keeps a custom icon on the application directory. An updater replaces that directory.
 * Remember the bundle version alongside the icon, so removing the icon by hand on the same version sticks.
 */
export function macLook(bundle: string, appData: string, product: string, version: string, host: () => IconHost): InstalledLook | null {
  const name = basename(bundle, '.app')
  if (!name || name === product || name === '.' || name === '..') return null
  const dir = join(appData, 'gugu-partner', name)
  const own = join(bundle, 'Icon\r')
  const icon = join(dir, 'icon.png')
  const receipt = join(dir, 'version')
  const remembered = existsSync(icon) && existsSync(receipt)
  if (!existsSync(own)) {
    if (!remembered) return null
    if (readFileSync(receipt, 'utf8') === version) {
      rmSync(receipt)
      rmSync(icon)
      return null
    }
    if (!host().restoreBundleIcon(readFileSync(icon))) throw new Error('Finder refused to restore the application icon')
  } else if (!remembered || lstatSync(own).mtimeMs > lstatSync(icon).mtimeMs) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(icon + '.' + process.pid, host().bundleIcon(), { mode: 0o600, flag: 'wx' })
    renameSync(icon + '.' + process.pid, icon)
  }
  if (!remembered || readFileSync(receipt, 'utf8') !== version) {
    writeFileSync(receipt + '.' + process.pid, version, { mode: 0o600, flag: 'wx' })
    renameSync(receipt + '.' + process.pid, receipt)
  }
  return { name, icon }
}
