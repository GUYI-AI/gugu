// The front door through which the desktop main process (main.ts) reaches the session backend for the App host it runs (working copies, App notifications, App files and file sync).
// Re-exports only: root code imports these names from here, never from ../session directly.
export { workingCopyStreams } from '../../session/main/core/apps/working-copy-files'
export const loadAppNotifications = () => import('../../session/main/core/apps/app-notifications')
export const loadAppFiles = () => import('../../session/main/core/apps/app-files')
export const loadFileHandlers = () => import('../../session/main/core/app/file-handlers')
export { setFolderFileActions } from '../../session/main/core/apps/folder-file-actions'
