// The front door through which the desktop's main (main.ts) gives the login import the Mac helper it reads the keychain
// with. Kept apart from desktop-browser.ts: main.ts is in the server's build too, and that one loads the desktop-only
// browser procedures. Re-exports only.
export { provideBrowserKeychainHelper } from '../../session/main/core/browser/browser-keychain-reader'
