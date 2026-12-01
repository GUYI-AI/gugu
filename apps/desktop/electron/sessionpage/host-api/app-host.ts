// The front door through which the desktop main process (main.ts) reaches the session backend for the App host it runs (working copies, App notifications, App files and file sync).
// Re-exports only: root code imports these names from here, never from ../session directly.
export { createWorkingCopyStreamer } from '../../session/main/core/extensions/working-copy-files'
export const loadExtensionNotifications = () => import('../../session/main/core/extensions/extension-notifications')
export const loadAppFiles = () => import('../../session/main/core/extensions/app-files')
export const loadFileSync = () => import('../../session/main/core/extensions/file-sync')
