import { app, BrowserWindow, nativeImage, shell, type NativeImage } from 'electron'
import { lstatSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { win32 } from 'node:path'
import { readStateFile, writeStateFile } from './app-state'
import { setWindowsTrayIcon } from './desktop-tray-host'
import { getArgValue } from './process-args'
import { updateWindowsApplicationShortcuts, type WindowsInstallation } from './windows-application-shortcuts'

function iconId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-z][a-z0-9]{0,31}$/.test(id)
    && !/^(default|auto|con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(id)
}

function installation(local: string): WindowsInstallation {
  const exe = process.execPath
  const { name, productName, guguWindowsAppId: appId, description } = JSON.parse(
    readFileSync(win32.join(app.getAppPath(), 'package.json'), 'utf8'),
  )
  if (typeof appId !== 'string' || !/^[a-z0-9.-]+$/i.test(appId) || !description
    || !productName || win32.basename(productName) !== productName
    || !/^[a-z0-9-]+$/.test(name) || win32.basename(exe).toLowerCase() !== name + '.exe') {
    throw new Error('Invalid Windows application identity')
  }
  const installed = { exe, appId, description, productName, shortcutName: productName, originalIcon: exe }
  // The production installer can have a single, user-local distributor
  // icon. It stays the installation default even after changing servers.
  const directory = win32.join(local, 'gugu-partner')
  if (name === 'gugu' && lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
    const icons = readdirSync(directory, { withFileTypes: true }).filter(f => f.isFile() && /^.+\.ico$/i.test(f.name))
    if (icons.length > 1) throw new Error('Ambiguous Windows installation icon')
    if (icons.length) {
      installed.shortcutName = icons[0].name.slice(0, -4)
      installed.originalIcon = win32.join(directory, icons[0].name)
    }
  }
  return installed
}

type WindowIcon = { path: string; image: NativeImage; appId?: string }
let active: WindowIcon | undefined

function paintWindow(window: BrowserWindow, icon: WindowIcon): void {
  if (window.isDestroyed()) return
  window.setIcon(icon.image)
  // Keep the existing launch command, display name and taskbar grouping.
  if (icon.appId) window.setAppDetails({ appId: icon.appId, appIconPath: icon.path, appIconIndex: 0 })
}

function installedApplication() {
  const local = process.env.LOCALAPPDATA
  const isolated = getArgValue('--user-data-dir') !== undefined || process.argv.includes('--user-data-dir')
    || process.env.GUGU_USER_DATA_DIR
  const packaged = app.isPackaged && !isolated
  if (packaged && (!local || !/^[a-z]:\\/i.test(local))) throw new Error('Missing Windows local application data directory')
  const install = packaged && local ? installation(local) : undefined
  return { local, install }
}

async function applyWindowIcon(path: string, install?: WindowsInstallation) {
  const stock = path === process.execPath
  if (active?.path !== path && (active || !stock)) {
    const image = stock ? await app.getFileIcon(path, { size: 'large' }) : nativeImage.createFromPath(path)
    if (image.isEmpty()) throw new Error('Could not decode the Windows application icon')
    const next = { path, image, appId: install?.appId }
    if (!active && install) app.setAppUserModelId(install.appId)
    for (const window of BrowserWindow.getAllWindows()) paintWindow(window, next)
    setWindowsTrayIcon(stock ? null : image)
    if (!active) {
      app.on('browser-window-created', (_, window) => {
        if (active) paintWindow(window, active)
      })
    }
    active = next
  }
}

async function applyIcon(id: string, assetDirectory: string): Promise<void> {
  if (id !== 'default' && !iconId(id)) throw new Error('Invalid Windows application icon')
  const { local, install } = installedApplication()
  const path = id === 'default' ? install?.originalIcon ?? process.execPath : win32.join(assetDirectory, id + '.ico')
  await applyWindowIcon(path, install)
  if (!install || !local) return
  // Install the first window's icon synchronously. Yield before touching
  // Explorer so the desktop does not wait for shortcut reconciliation.
  await new Promise<void>(resolve => setImmediate(resolve))
  // @@@windows-icon-restore - userData changes on a server switch. Keep
  // only the resource IDs touched by this installation outside that scope.
  // A later build may have an empty catalogue and no longer ship these files.
  const receipt = win32.join(local, 'gugu', 'application-icons', install.appId + '.json')
  const stored = readStateFile(receipt).icons
  const previous: string[] = Array.isArray(stored) ? stored.filter(iconId) : []
  if (id === 'default' && !previous.length) return
  // Record before the first change, so an interrupted update can be
  // repaired on the next launch. No shortcut or icon file is ever deleted.
  if (id !== 'default' && !previous.includes(id)) {
    mkdirSync(win32.dirname(receipt), { recursive: true })
    writeStateFile(receipt, { icons: [...previous, id] })
  }
  await updateWindowsApplicationShortcuts(shell, install, app.getPath('desktop'), app.getPath('appData'),
    previous.map(value => win32.join(assetDirectory, value + '.ico')), path)
  if (id === 'default') writeStateFile(receipt, { icons: [] })
}

let pending: Promise<void> | undefined

export async function applyWindowsApplicationIcon(id: string, assetDirectory: string): Promise<void> {
  const apply = () => applyIcon(id, assetDirectory)
  // Restoring the executable's icon is asynchronous. A subsequent switch wins.
  const current = pending ? pending.then(apply, apply) : apply()
  pending = current
  try {
    await current
  } finally {
    if (pending === current) pending = undefined
  }
}
