// Root external-import/** reaches the session backend only through this file (store.ts also runs inside the external history worker, so nothing that needs Electron or the app database goes here).
export { openPhysicalDatabase } from '../../session/main/db/physical-connection'
export { desktopWorkerPath } from '../../session/main/worker-manifest'
export { plainHomePath, multipleSourceAccounts, thisMachine, historyVersion, historySizeError, MAX_HISTORY_BYTES, type SetupMachine } from '../../session/main/core/environment-import/setup-machine'
export { scanGrokChats, readGrokChats } from '../../session/main/core/environment-import/grok-bot'
