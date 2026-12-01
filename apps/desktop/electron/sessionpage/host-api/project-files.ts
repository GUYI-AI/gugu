// Used by projectFileHost.ts, projectFileImport.ts and projectFilePublication.ts: the only way root reaches the session backend for working-copy file transfer and dropped files.
export { etagOf, inWorkspace, readWorkspaceChunk, streamFileRange } from '../../session/main/core/files/workspace-transfer'
export { inferDroppedBlobExtension, normalizeDroppedImageBytes } from '../../session/main/core/pty/persist-dropped-blob'
