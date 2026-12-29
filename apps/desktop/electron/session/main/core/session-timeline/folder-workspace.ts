import { canonicalPath } from '@gugu/session-core/files';
import { resolveProjectWorkspace } from './create-session';

const resolving = new Map<string, Promise<{ projectId: string; workspaceId: string }>>();

/**
 * A folder of this machine as a working copy: the project it is in — registered if it is in none, as a remote agent's
 * folder is — and that project's workspace. Its files are read (`localRootOf`) and watched from another machine
 * (`sessionTimeline.resolveFolderWorkspace`) through this one step, and a folder asked for again while it is still being
 * found waits for that answer: it is found or registered once, never twice at once.
 */
export function resolveFolderWorkspace(path: string): Promise<{ projectId: string; workspaceId: string }> {
  const folder = canonicalPath(path);
  const pending = resolving.get(folder) ?? resolveProjectWorkspace({ projectPath: folder }).then((resolved) => {
    if (!resolved.ok) throw new Error(resolved.error.message);
    return { projectId: resolved.value.projectId, workspaceId: resolved.value.repositoryWorkspaceId };
  }).finally(() => resolving.delete(folder));
  resolving.set(folder, pending);
  return pending;
}
