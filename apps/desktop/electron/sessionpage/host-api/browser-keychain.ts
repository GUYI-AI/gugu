// The front door through which the desktop's main (main.ts) gives the login import the Mac helper it reads the keychain
// with. Re-exports only.
export { provideBrowserKeychainHelper } from '../../session/main/core/browser/browser-keychain-reader'
