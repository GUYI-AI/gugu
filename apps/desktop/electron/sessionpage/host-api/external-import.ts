// Root external-import/** reaches the session backend only through this file (store.ts also runs inside the cursor-import worker, so nothing that needs Electron or the app database goes here).
export { openPhysicalDatabase } from '../../session/main/db/physical-connection'
export { desktopWorkerPath } from '../../session/main/worker-manifest'
export { assertImportOffered } from '../../session/main/core/import-offered'
