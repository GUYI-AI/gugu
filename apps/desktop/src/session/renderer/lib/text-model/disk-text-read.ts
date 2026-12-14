import { EDITOR_CONFIRM_FILE_BYTES } from '@renderer/lib/editor/file-size-limits';
import { workspaceRpc } from '@renderer/features/sessions/workspace-backend/workspace-backend';

export interface DiskTextRead {
  content: string;
  binary?: boolean;
  truncated: boolean;
  totalSize: number;
}

/** Read the workspace's current disk contents without acquiring or changing a text model. */
export async function readDiskText(
  projectId: string,
  workspaceId: string,
  filePath: string,
  external = false,
  maxBytes = EDITOR_CONFIRM_FILE_BYTES,
): Promise<DiskTextRead> {
  // Outside the workspace the path is absolute and only readExternalFile accepts
  // it; both calls answer with the same shape (content / binary / truncated / size),
  // so everything downstream — status, eviction, too-large — stays one code path.
  const res = external
    ? await workspaceRpc(projectId).files.readExternalFile(projectId, workspaceId, filePath, maxBytes)
    : await workspaceRpc(projectId).files.readFile(projectId, workspaceId, filePath, maxBytes);
  if (!res.success) {
    const detail = 'message' in res.error ? res.error.message : JSON.stringify(res.error);
    throw new Error(`registerModel(disk): readFile failed for ${filePath}: ${detail}`);
  }
  const result = res.data.content;
  if (result === null) throw new Error(`registerModel(disk): null content for ${filePath}`);
  return {
    content: result,
    binary: res.data.binary,
    truncated: res.data.truncated,
    totalSize: res.data.totalSize,
  };
}
