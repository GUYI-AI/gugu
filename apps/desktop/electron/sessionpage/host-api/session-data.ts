// The front door through which the desktop main process reaches the session data directory's setup: the account lock it
// takes on an account's directory, and the account's directory made (its shared session data split first) before its process starts.
// The device preferences are read before that split, so their record adopts what the shared database kept
// (machine-record.ts @@@machine-record-account-process).
// Re-exports only: root code imports these names from here, never from ../session directly.
export { setAccountDirectoryLock, makeAccountDirectory } from '../../session/main/db/session-data-dir'
export { readDevicePreferencesDelta } from '../../session/main/core/settings/device-preferences-record'
