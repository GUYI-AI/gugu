// Used by projectFileHost.ts, projectFileImport.ts and projectFilePublication.ts: the only way root reaches the session backend for working-copy file transfer.
export { etagOf, inWorkspace, readWorkspaceChunk, streamFileRange } from '../../session/main/core/files/workspace-transfer'
