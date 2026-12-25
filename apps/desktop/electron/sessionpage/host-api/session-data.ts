// The front door through which the desktop main process reaches the session data directory's setup: the account lock it
// takes on an account's directory. Re-exports only: root code imports from here, never from ../session directly.
export { setAccountDirectoryLock } from '../../session/main/db/session-data-dir'
