// The front door through which the desktop main process reaches the session data directory's setup: the account lock it
// takes on an account's directory, and the desktop's shared session data split per account before an account's process starts.
// Re-exports only: root code imports these names from here, never from ../session directly.
export { setAccountDirectoryLock, upgradeDesktopSessions } from '../../session/main/db/session-data-dir'
