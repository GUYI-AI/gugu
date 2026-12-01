// Used by projectFileHost.ts, projectFileImport.ts, projectFilePublication.ts and desktopFileAccess.ts: the only way root reaches the session backend for working-copy file transfer and dropped files.
export type { setAccountFileResolver } from '../../session/main/core/extensions/account-token'
export { etagOf, inWorkspace, readWorkspaceChunk, streamFileRange } from '../../session/main/core/files/workspace-transfer'
export { inferDroppedBlobExtension, normalizeDroppedImageBytes } from '../../session/main/core/pty/persist-dropped-blob'
