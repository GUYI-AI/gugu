import { app, type BrowserWindow } from 'electron'
import { createRequire } from 'node:module'
import { windowControlsPath } from './foundation/mac-native'
import { SIDEBAR_TRAFFIC_LIGHT_POSITION, sidebarTrafficLightPosition } from '@shared/window-chrome-native'
import { createLogger } from './lib/logger'

type NativeControls = {
  setSpacing(handle: Buffer, margin: number, reduction: number): void
  bundleServerDomain(): string | null
  bundleIcon(): Buffer
  restoreBundleIcon(png: Buffer): boolean
  setAppMenuTitle(title: string): void
}
let nativeControls: NativeControls | null | undefined

export function loadNativeControls(): NativeControls | null {
  if (nativeControls !== undefined) return nativeControls
  try {
    nativeControls = createRequire(import.meta.url)(windowControlsPath(app)) as NativeControls
  } catch (error) {
    nativeControls = null
    createLogger('window-chrome').warn({ error }, 'Native window spacing unavailable')
  }
  return nativeControls
}

const byWindow = new WeakMap<BrowserWindow, (progress: number) => void>()

function trackSidebarWindow(window: BrowserWindow) {
  const controls = loadNativeControls()
  let progress = 0
  const apply = () => {
    if (window.isDestroyed() || window.isFullScreen()) return
    const position = sidebarTrafficLightPosition(progress)
    const inset = position.x - SIDEBAR_TRAFFIC_LIGHT_POSITION.x
    const reduction = controls ? Math.max(0, 3 - inset * 0.3) : 0
    // Electron keeps the current gap when it redraws on focus and resize.
    // Give it the compact group's left inset so both layouts use the same centre.
    const margin = { x: position.x + Math.round(reduction), y: position.y }
    const current = window.getWindowButtonPosition()
    if (current?.x !== margin.x || current?.y !== margin.y) window.setWindowButtonPosition(margin)
    controls?.setSpacing(window.getNativeWindowHandle(), position.x, reduction)
  }
  window.on('resize', () => setImmediate(apply))
  window.on('leave-full-screen', () => setImmediate(apply))
  return (next: number) => {
    progress = next
    apply()
  }
}

export function updateMacSidebarWindowControls(window: BrowserWindow, progress: number): void {
  let update = byWindow.get(window)
  if (!update) {
    update = trackSidebarWindow(window)
    byWindow.set(window, update)
  }
  update(progress)
}
