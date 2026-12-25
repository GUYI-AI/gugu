import { once } from '@gugu/session-shared';
import type { Workspace } from './workspace';

export type TeardownMode = 'detach' | 'terminate';

type WorkspaceHooks = {
  onCreate?: (workspace: Workspace) => Promise<void>;
  onCreateSideEffect?: (workspace: Workspace) => void;
  onDestroy?: (workspace: Workspace) => Promise<void>;
  onDetach?: (workspace: Workspace) => Promise<void>;
};

type WorkspaceAcquireResult = {
  workspace: Workspace;
};

export type WorkspaceFactoryResult = WorkspaceAcquireResult & WorkspaceHooks;

type WorkspaceEntry = WorkspaceFactoryResult & {
  refCount: number;
  projectId: string;
  started?: Promise<void>;
  /** Single-flight release of the workspace's native leases. */
  release: () => Promise<void>;
};

class WorkspaceRegistry {
  private entries = new Map<string, WorkspaceEntry>();
  private acquiring = new Map<string, Promise<WorkspaceEntry>>();

  async acquire(
    key: string,
    projectId: string,
    factory: () => Promise<WorkspaceFactoryResult>,
    { retain = true }: { retain?: boolean } = {}
  ): Promise<WorkspaceAcquireResult> {
    let entry = this.entries.get(key);
    if (!entry) {
      let pending = this.acquiring.get(key);
      if (!pending) {
        pending = factory().then(result => {
          const created = {
            ...result, refCount: 0, projectId,
            release: once(async () => result.workspace.dispose()),
          };
          this.entries.set(key, created);
          return created;
        }).finally(() => this.acquiring.delete(key));
        this.acquiring.set(key, pending);
      }
      entry = await pending;
    }

    // A cache lookup owns no lifecycle. The first actual mount starts it, even after a cold lookup.
    if (retain && ++entry.refCount === 1) {
      entry.onCreateSideEffect?.(entry.workspace);
      entry.started = entry.onCreate?.(entry.workspace);
    }
    if (entry.started) await entry.started;
    return { workspace: entry.workspace };
  }

  async teardown(key: string, mode: TeardownMode = 'terminate'): Promise<void> {
    const entry = this.entries.get(key);
    if (!entry) {
      const inFlight = this.acquiring.get(key);
      if (inFlight) {
        await inFlight;
        await this.teardown(key, mode);
      }
      return;
    }

    if (entry.refCount > 1) {
      entry.refCount -= 1;
      return;
    }

    this.entries.delete(key);
    if (entry.refCount && mode === 'terminate') {
      await entry.onDestroy?.(entry.workspace);
    }
    await entry.release();
    await entry.workspace.lifecycleService.dispose();
    if (entry.refCount && mode === 'detach') {
      await entry.onDetach?.(entry.workspace);
    }
  }

  get(key: string): Workspace | undefined {
    return this.entries.get(key)?.workspace;
  }

  listForProject(projectId: string): { workspaceId: string; path: string }[] {
    return Array.from(this.entries.entries())
      .filter(([, entry]) => entry.projectId === projectId)
      .map(([workspaceId, entry]) => ({ workspaceId, path: entry.workspace.path }));
  }

  refCount(key: string): number {
    return this.entries.get(key)?.refCount ?? 0;
  }

  async teardownAllForProject(projectId: string, mode: TeardownMode = 'terminate'): Promise<void> {
    const keys = Array.from(this.entries.entries())
      .filter(([, e]) => e.projectId === projectId)
      .map(([k]) => k);
    await Promise.all(keys.map((k) => this.teardown(k, mode)));
  }

  async teardownAll(mode: TeardownMode = 'terminate'): Promise<void> {
    const entries = Array.from(this.entries.values());
    this.entries.clear();
    await Promise.all(
      entries.map(async (entry) => {
        if (entry.refCount && mode === 'terminate') {
          await entry.onDestroy?.(entry.workspace);
        }
        await entry.release();
        await entry.workspace.lifecycleService.dispose();
        if (entry.refCount && mode === 'detach') {
          await entry.onDetach?.(entry.workspace);
        }
      })
    );
  }

  async releaseLeasesForProject(projectId: string): Promise<void> {
    const entries = Array.from(this.entries.values()).filter(
      (entry) => entry.projectId === projectId
    );
    await Promise.all(entries.map((entry) => entry.release()));
  }
}

export const workspaceRegistry = new WorkspaceRegistry();
