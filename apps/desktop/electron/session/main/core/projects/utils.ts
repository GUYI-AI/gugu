import { eq } from 'drizzle-orm';
import type { CanonicalPath } from '@gugu/session-core/files';
import { db } from '@main/db/client';
import { workspaces } from '@main/db/schema';
import { isRetiredRemoteWorkspace } from '@main/core/workspaces/resolve-workspace-kind';
import type { Workspace } from '@main/core/workspaces/workspace';
import { workspaceRegistry } from '@main/core/workspaces/workspace-registry';
export { resolveSession } from './resolve-session';

type WorkspaceRestorer = (projectId: string | undefined, workspaceId: string) => Promise<Workspace | null>;
let restoreWorkspace: WorkspaceRestorer | undefined;

export function setWorkspaceRestorer(restore: WorkspaceRestorer): void {
  restoreWorkspace = restore;
}

export async function resolveWorkspace(projectId: string | undefined, workspaceId: string) {
  const cached = workspaceRegistry.get(workspaceId);
  if (cached) return cached;
  if (!restoreWorkspace) throw new Error('Workspace restore is not wired');
  return restoreWorkspace(projectId, workspaceId);
}

/**
 * A workspace's local path from its persisted record: the path mounting it uses, known before (or without) mounting
 * it. Null when there is none: the row is missing, has no path, or is a retired remote row (its stored path is not a
 * folder on this computer). How to fail on null is the caller's.
 */
export function persistedWorkspacePath(workspaceId: string): CanonicalPath | null {
  const row = db
    .select({ path: workspaces.path, kind: workspaces.kind, type: workspaces.type, location: workspaces.location })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .get();
  return row?.path && !isRetiredRemoteWorkspace(row) ? row.path : null;
}
