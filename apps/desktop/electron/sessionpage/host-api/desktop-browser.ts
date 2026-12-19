// The front door through which the desktop gives the session backend its browser procedures (Chrome install, login import,
// data clearing; provided by the window's entry, window-entry.ts) and the Mac helper the login import reads the keychain with
// (provided by main.ts). Re-exports only.
export { provideDesktopBrowser } from '../../session/main/core/browser/desktop-browser-provider'
export { provideBrowserKeychainHelper } from '../../session/main/core/browser/browser-keychain-reader'
