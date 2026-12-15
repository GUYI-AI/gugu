import type { IDisposable, IInitializable } from '@gugu/session-shared';
import { eq } from 'drizzle-orm';
import { githubRepositoryResolver } from '@main/core/github/services/github-repository-resolver';
import {
  resolveProjectGitHubAuthContext,
  type ProjectGitHubAuthContextError,
} from '@main/core/github/services/project-github-auth-context';
import { projectManager } from '@main/core/projects/project-manager';
import { projectSettingsService } from '@main/core/projects/settings/project-settings-service';
import { sessionWorkspaceManager } from '@main/core/sessions/session-workspace-manager';
import { db } from '@main/db/client';
import { projectRemotes } from '@main/db/schema';
import { events } from '@main/lib/events';
import { log } from '@main/lib/logger';
import { prSyncProgressChannel } from '@shared/core/pull-requests/prEvents';
import { parseRepositoryRef } from '@shared/repository-ref';
import { prSyncEngine } from './pr-sync-engine';
import { syncProjectRemotes } from './project-remotes-service';

const INCREMENTAL_SYNC_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

type ProjectSync = {
  unsubscribe?: () => void;
  intervals: ReturnType<typeof setInterval>[];
  urls?: string[];
};

/**
 * Wires sync coordinator to application lifecycle events.
 * Called from project providers at mount, unmount, provision, and repository remote changes.
 */
export class PrSyncScheduler implements IInitializable, IDisposable {
  private readonly _projects = new Map<string, ProjectSync>();
  private _unsubscribes: Array<() => void> = [];

  initialize(): void {
    this._unsubscribes = [
      projectManager.on('projectOpened', (id) => this.onProjectMounted(id)),
      projectManager.on('projectClosed', (id) => this.onProjectUnmounted(id)),
      sessionWorkspaceManager.hooks.on('session:provisioned', ({ projectId, branchName }) => {
        void this.onSessionProvisioned(projectId, branchName);
      }),
      projectSettingsService.on('project-settings:changed', ({ projectId }) => {
        void this.onProjectSettingsChanged(projectId);
      }),
    ];
  }

  dispose(): void {
    for (const unsub of this._unsubscribes) unsub();
    this._unsubscribes = [];
    for (const projectId of this._projects.keys()) this.onProjectUnmounted(projectId);
  }

  async onProjectMounted(projectId: string): Promise<void> {
    const project = projectManager.getProject(projectId);
    if (!project || this._projects.has(projectId)) return;
    const state: ProjectSync = { intervals: [] };
    this._projects.set(projectId, state);
    const mounted = () => this._projects.get(projectId) === state;
    try {
      const repository = (await project.git.open())?.repository;
      if (!mounted() || !repository) return;

      // Subscribe before the first read. Serialize config changes with that read, keeping the last good
      // remote set and its intervals if Git temporarily fails.
      let pending = Promise.resolve();
      const refresh = () => {
        pending = pending.then(async () => {
          if (!mounted()) return;
          const remotes = await repository.getRemotes();
          if (!mounted()) return;
          await syncProjectRemotes(projectId, remotes);
          const resolved = await Promise.all(remotes.map(r => githubRepositoryResolver.resolve(r.url)));
          if (!mounted()) return;
          const urls = resolved.flatMap(result => {
            if (result.success) return [result.data.repositoryUrl];
            if (result.error.type === 'host_unreachable' || result.error.type === 'host_error') {
              throw new Error(result.error.reason);
            }
            return [];
          });
          this._stopSync(state);
          state.urls = urls;
          for (const url of urls) {
            const sync = () => this._syncRemote(projectId, url, urls);
            state.intervals.push(setInterval(() => { void sync(); }, INCREMENTAL_SYNC_INTERVAL_MS));
            await sync();
            if (!mounted()) return;
          }
        }).catch(error => {
          log.warn('PrSyncScheduler: failed to sync project remotes', { projectId, error: String(error) });
        });
        return pending;
      };
      const unsubscribe = await repository.subscribeRemotes(refresh);
      if (!mounted()) return unsubscribe();
      state.unsubscribe = unsubscribe;
      await refresh();
    } catch (error) {
      if (mounted()) this.onProjectUnmounted(projectId);
      log.warn('PrSyncScheduler: cannot watch remote configuration', { projectId, error: String(error) });
    }
  }

  onProjectUnmounted(projectId: string): void {
    const state = this._projects.get(projectId);
    if (!state) return;
    this._projects.delete(projectId);
    state.unsubscribe?.();
    this._stopSync(state);
  }

  private _stopSync(state: ProjectSync): void {
    for (const handle of state.intervals.splice(0)) clearInterval(handle);
    for (const url of state.urls ?? []) prSyncEngine.cancel(url);
  }

  // ── Task lifecycle ─────────────────────────────────────────────────────────

  async onSessionProvisioned(projectId: string, sessionBranch: string | undefined): Promise<void> {
    if (!sessionBranch) return;

    const remoteUrls = await this._getGitHubRemoteUrls(projectId);
    for (const url of remoteUrls) {
      const prNumber = await this._findPrNumberForBranch(url, sessionBranch);
      if (prNumber !== null) {
        void this._syncSingle(projectId, url, prNumber);
      }
    }
  }

  // ── Remote model changes ───────────────────────────────────────────────────

  async onProjectSettingsChanged(projectId: string): Promise<void> {
    const urls = this._projects.get(projectId)?.urls;
    if (!urls) return;
    for (const url of urls) prSyncEngine.cancel(url);
    for (const url of urls) await this._syncRemote(projectId, url, urls);
  }

  private async _resolveAuthContext(
    projectId: string,
    remoteUrl: string,
    kind: 'incremental' | 'single' = 'incremental'
  ) {
    const authContext = await resolveProjectGitHubAuthContext(projectId);
    if (authContext.success) return authContext.data;

    log.warn('PrSyncScheduler: failed to resolve project GitHub account context', {
      projectId,
      error: authContext.error.message,
    });
    this._emitAuthResolutionError(remoteUrl, kind, authContext.error);
    return null;
  }

  private async _syncRemote(projectId: string, remoteUrl: string, urls: string[]): Promise<void> {
    const authContext = await this._resolveAuthContext(projectId, remoteUrl);
    if (!authContext || this._projects.get(projectId)?.urls !== urls) return;
    void prSyncEngine.sync(remoteUrl, authContext);
  }

  private async _syncSingle(projectId: string, remoteUrl: string, prNumber: number): Promise<void> {
    const authContext = await this._resolveAuthContext(projectId, remoteUrl, 'single');
    if (!authContext) return;
    void prSyncEngine.syncSingle(remoteUrl, prNumber, authContext);
  }

  private _emitAuthResolutionError(
    remoteUrl: string,
    kind: 'incremental' | 'single',
    error: ProjectGitHubAuthContextError
  ): void {
    if (error.type !== 'unconfigured') return;
    events.emit(prSyncProgressChannel, {
      remoteUrl,
      kind,
      status: 'error',
      error: error.message,
    });
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  private async _getGitHubRemoteUrls(projectId: string): Promise<string[]> {
    const cached = this._projects.get(projectId)?.urls;
    if (cached) return cached;

    const rows = await db
      .select({ remoteUrl: projectRemotes.remoteUrl })
      .from(projectRemotes)
      .where(eq(projectRemotes.projectId, projectId));

    return rows.flatMap((r) => {
      const repository = parseRepositoryRef(r.remoteUrl);
      return repository ? [repository.repositoryUrl] : [];
    });
  }

  private async _findPrNumberForBranch(
    repositoryUrl: string,
    sessionBranch: string
  ): Promise<number | null> {
    const { pullRequests } = await import('@main/db/schema');
    const { and, eq: deq } = await import('drizzle-orm');
    const rows = await db
      .select({ identifier: pullRequests.identifier })
      .from(pullRequests)
      .where(
        and(
          deq(pullRequests.repositoryUrl, repositoryUrl),
          deq(pullRequests.headRefName, sessionBranch)
        )
      )
      .limit(1);

    if (!rows[0]?.identifier) return null;
    const n = Number.parseInt(rows[0].identifier.replace('#', ''), 10);
    return Number.isNaN(n) ? null : n;
  }
}

export const prSyncScheduler = new PrSyncScheduler();
