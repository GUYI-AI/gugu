import { persistedWorkspacePath } from '@main/core/projects/utils';
import type { DraftCall } from '@shared/core/editor/draft';
import { createRPCController } from '@shared/lib/ipc/rpc';
import { editorDraft } from '../extension-file-runtime';

export const editorBufferController = createRPCController({
  /** `files.draft` for the app's own editor, on the same record. */
  draft: (projectId: string, workspaceId: string, filePath: string, call: DraftCall) =>
    editorDraft(persistedWorkspacePath(workspaceId), projectId, workspaceId, filePath, call),
});
