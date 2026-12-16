import { gitRepoUpdateChannel, gitWorktreeUpdateChannel } from '@shared/core/git/events';
import { HEAD_REF, STAGED_REF } from '@shared/core/git/types';
import type { TextModelRegistry } from './model-registry';
import { workspaceEvents } from '@renderer/features/sessions/workspace-backend/workspace-backend';
import { log } from '@renderer/utils/logger';

/** Git models follow the visible repository and worktree. Disk models own their exact file watches. */
export function wireModelRegistryInvalidation(registry: TextModelRegistry): () => void {
  const refresh = (uri: string) => {
    void registry.invalidateModel(uri).catch(error => log.error('Failed to refresh editor model', { uri, error }));
  };
  // Workspace index/HEAD changes → invalidate staged or HEAD git:// models.
  const unsubWorkspace = workspaceEvents.on(gitWorktreeUpdateChannel, ({ workspaceId, update }) => {
    const ref = update.kind === 'status' ? STAGED_REF : HEAD_REF;
    for (const uri of registry.findGitUris({ workspaceId, ref })) {
      refresh(uri);
    }
  });

  const unsubRefs = workspaceEvents.on(gitRepoUpdateChannel, ({ projectId, update }) => {
    if (update.kind !== 'refs') return;
    const refKind = 'branch';
    for (const uri of registry.findGitUris({ projectId, refKind })) {
      refresh(uri);
    }
  });

  return () => {
    unsubWorkspace();
    unsubRefs();
  };
}
