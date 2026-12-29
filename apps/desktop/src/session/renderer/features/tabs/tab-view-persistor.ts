import { keepInWorkspace, readWorkspace, writeWorkspace, type WorkspaceNode } from '@/lib/workspace/workspace';
import type { TabGroupsSnapshot } from '@shared/view-state';
import type { TabPersistenceAdapter } from './persistence';

/** Shared persistence for a view's tab strip: the `tabs` field of its workspace node (a session's, a chat's). */
export class TabViewPersistor implements TabPersistenceAdapter {
  constructor(
    private readonly _node: Exclude<WorkspaceNode, string>,
    private readonly _options?: {
      normalize?: (snapshot: TabGroupsSnapshot) => TabGroupsSnapshot;
      migrate?: (aggregate: unknown) => TabGroupsSnapshot | null;
    },
  ) {}

  load(fallback?: unknown): TabGroupsSnapshot | null {
    let snapshot = readWorkspace<TabGroupsSnapshot>(this._node, 'tabs');
    if (!snapshot) {
      const migrated = this._options?.migrate?.(fallback ?? readWorkspace(this._node, 'view'));
      if (!migrated) return null;
      snapshot = migrated;
      writeWorkspace(this._node, 'tabs', snapshot);
    }
    return this._options?.normalize?.(snapshot) ?? snapshot;
  }

  start(getSnapshot: () => TabGroupsSnapshot): () => void {
    return keepInWorkspace(this._node, 'tabs', getSnapshot);
  }
}
