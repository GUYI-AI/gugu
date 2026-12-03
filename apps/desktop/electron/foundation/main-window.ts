import type { BrowserWindow } from 'electron'

let _window: BrowserWindow | null = null

/** The window ipc-bridge's setMainWindow registered, as stored (may be destroyed); elsewhere use getMainWindow. */
export { _window as registeredMainWindow }

/** Only ipc-bridge writes it: setMainWindow, and its `closed` handler. */
export function setRegisteredMainWindow(win: BrowserWindow | null): void {
  _window = win
}

/** The actual application host registered by main.ts; never infer it from window enumeration order. */
export function getMainWindow(): BrowserWindow | null {
  return _window && !_window.isDestroyed() ? _window : null
}
