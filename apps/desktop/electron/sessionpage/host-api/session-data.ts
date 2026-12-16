// The front door through which the desktop main process reaches the session data directory's setup: the account lock it
// takes on an account's directory, and the account's directory made (its shared session data split first) before its process starts.
// Re-exports only: root code imports these names from here, never from ../session directly.
export { setAccountDirectoryLock, makeAccountDirectory } from '../../session/main/db/session-data-dir'
