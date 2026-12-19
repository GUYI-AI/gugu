// The front door through which the desktop window's entry (window-entry.ts) gives the session backend the desktop's
// browser procedures (Chrome install, login import, data clearing). Re-exports only.
export { provideDesktopBrowser } from '../../session/main/core/browser/desktop-browser-provider'
