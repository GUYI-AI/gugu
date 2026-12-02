import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { canonicalPath, isFileNotFoundCode, type CanonicalPath } from '@gugu/session-core/files';
import { err, ok, withLease } from '@gugu/session-shared';
import { eq, sql } from 'drizzle-orm';
import { projectEvents } from '@main/core/projects/project-events';
import { projectManager } from '@main/core/projects/project-manager';
import { statAbsolute } from '@main/core/runtime/files-helpers';
import { runtimeManager } from '@main/core/runtime/runtime-manager';
import { db } from '@main/db/client';
import { projects } from '@main/db/schema';
import { log } from '@main/lib/logger';
import { isImplicitSessionHomeProjectId } from '@shared/core/projects/session-home-project';
import type { CreateProjectResult, LocalProject, ProjectPathStatus } from '@shared/projects';
import { isAppKeptDirectory } from '../app-kept-directory';
import { getDirectoryStatus } from '../path-utils';
import { ensureProjectRepository } from './create-project-utils';
import { ensureRepositoryWorkspace } from './ensure-repository-workspace';
import { getLocalProjectByPath } from './getProjects';
import { attachProjectFolder, getProjectOwningAttachedFolder } from './project-folders';
import { recordProjectRegistration } from './project-registration-origin';

type CreateLocalProjectParams = {
  id?: string;
  path: string;
  name: string;
  initGitRepository?: boolean;
  createDirectory?: boolean;
  /** Import may accept non-Git folders without initializing them. */
  // #2358 Most imported local sessions measured were in non-Git folders. Requiring Git would exclude them; initializing Git would modify the user's folder.
  allowNonGit?: boolean;
  /** Imports reuse projects already registered at the repository root. */
  // Import often starts in a directory already registered as a project; reuse it instead of inserting a duplicate.
  reuseExisting?: boolean;
  /** Keep the original cwd so Claude can find imported sessions by directory. */
  // Normalizing to the repository root breaks Claude --resume: Claude stores sessions under the escaped original cwd.
  exactPath?: boolean;
  /** Automatically registered app-owned directories are workspaces. Manually added directories are projects. */
  automatic?: boolean;
};

type LocalProjectGitInfo = { rootPath: CanonicalPath; baseRef: string | null };

function recordManualProjectRegistration(project: LocalProject | undefined, automatic?: boolean): void {
  if (project && !automatic) {
    recordProjectRegistration({ projectId: project.id, path: project.path, createdAt: project.createdAt, source: 'person' });
  }
}

function claimExistingWorkspace(kept: LocalProject | undefined): CreateProjectResult | undefined {
  recordManualProjectRegistration(kept);
  if (kept?.kind === 'workspace' && !isImplicitSessionHomeProjectId(kept.id)) {
    db.update(projects).set({ kind: 'project', archivedAt: null, updatedAt: sql`CURRENT_TIMESTAMP` }).where(eq(projects.id, kept.id)).run();
    const { kind: _workspace, archivedAt: _archived, ...claimed } = kept;
    projectEvents._emit('project:created', claimed);
    return ok(claimed);
  }
}

function restoreLocalProject(existing: LocalProject, hasAttachedOwner: boolean): CreateProjectResult {
  db.update(projects).set({ archivedAt: null, updatedAt: sql`CURRENT_TIMESTAMP` }).where(eq(projects.id, existing.id)).run();
  const { archivedAt: _archived, ...restored } = existing;
  if (!hasAttachedOwner) delete restored.rootFolderDetached;
  projectEvents._emit('project:created', restored);
  return ok(restored);
}

function prepareLocalProjectDirectory(params: CreateLocalProjectParams): CreateProjectResult | undefined {
  if ((params.createDirectory || params.initGitRepository) && !fs.existsSync(params.path)) {
    try {
      fs.mkdirSync(params.path, { recursive: true });
    } catch (error) {
      return err({
        type: 'inspect-failed',
        path: params.path,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  const status = getDirectoryStatus(params.path);
  if (status.kind === 'inspect-failed') return err({ type: status.kind, path: params.path, message: status.message });
  if (status.kind !== 'directory') return err({ type: 'invalid-directory', path: params.path, message: 'Invalid directory' });
}

async function registerLocalProject(params: CreateLocalProjectParams, gitInfo: LocalProjectGitInfo): Promise<CreateProjectResult> {
  // Register the project and its root atomically before opening or publishing it.
  // A root registration failure must not leave an empty project. The transaction does not touch its files.
  const projectId = params.id ?? randomUUID();
  let project: LocalProject;
  try {
    project = db.transaction((tx) => {
      const row = tx.insert(projects).values({
        id: projectId,
        name: params.name,
        path: gitInfo.rootPath,
        workspaceProvider: 'local',
        baseRef: gitInfo.baseRef,
        kind: isImplicitSessionHomeProjectId(projectId) || (params.automatic && isAppKeptDirectory(gitInfo.rootPath)) ? 'workspace' : 'project',
        updatedAt: sql`CURRENT_TIMESTAMP`,
      }).returning().get();
      recordProjectRegistration({ projectId, path: row.path, createdAt: row.createdAt, source: params.automatic ? 'automatic' : 'person' }, tx);
      const created: LocalProject = {
        type: 'local',
        id: row.id,
        name: row.name,
        path: row.path,
        baseRef: row.baseRef ?? gitInfo.baseRef,
        repositoryWorkspaceId: null,
        ...(row.kind === 'workspace' ? { kind: 'workspace' as const } : {}),
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
      created.repositoryWorkspaceId = ensureRepositoryWorkspace(created, tx);
      return created;
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log.error('createLocalProject: project and root registration failed', { projectId, error: message });
    return err({ type: 'init-failed', path: gitInfo.rootPath, message });
  }

  await projectManager.openProject(project);
  projectEvents._emit('project:created', project);
  return ok(project);
}

function keepsExactProjectPath(params: CreateLocalProjectParams): boolean {
  return params.exactPath || (params.createDirectory && !params.initGitRepository) || isImplicitSessionHomeProjectId(params.id);
}

export async function createLocalProject(input: CreateLocalProjectParams): Promise<CreateProjectResult> {
  const params = { ...input, path: canonicalPath(input.path) };
  // #609 A person explicitly adding an existing app-owned directory promotes it to a project (owner 10-28), even if it is the home directory.
  if (!params.automatic) {
    const kept = await getLocalProjectByPath(params.path);
    const claimed = claimExistingWorkspace(kept);
    if (claimed) return claimed;
  }
  const directoryError = prepareLocalProjectDirectory(params);
  if (directoryError) return directoryError;

  let gitInfo: LocalProjectGitInfo;
  // Blank and app-owned session directories keep their path without consulting Git.
  if (keepsExactProjectPath(params)) {
    gitInfo = { rootPath: params.path, baseRef: null };
  } else {
    const repositoryResult = await withLease(runtimeManager.acquire(), (runtime) =>
      ensureProjectRepository(runtime.git, params.path, params.initGitRepository, params.allowNonGit)
    );
    if (!repositoryResult.success) return repositoryResult;
    gitInfo = { ...repositoryResult.data, rootPath: canonicalPath(repositoryResult.data.rootPath) };
  }

  // #7341 A folder belongs to one project. Restore or reattach its existing owner.
  const root = gitInfo.rootPath;
  const attached = await getProjectOwningAttachedFolder(root);
  const atPath = await getLocalProjectByPath(root);
  const project = attached ?? atPath;
  recordManualProjectRegistration(project, params.automatic);
  if (project) {
    const restore = project.archivedAt && !params.automatic;
    if (attached) return restore ? restoreLocalProject(attached, true) : ok(attached);
    if (project.rootFolderDetached && (restore || !project.archivedAt)) {
      const result = await attachProjectFolder(project.id, root);
      if (!result.success) return err({ type: 'init-failed', path: params.path, message: result.error.message });
      if (!restore) {
        const { rootFolderDetached: _detached, ...reattached } = project;
        return ok(reattached);
      }
    }
    if (restore) return restoreLocalProject(project, false);
  }
  if (params.reuseExisting) {
    // A concurrent registration may now own this normalized repository root.
    const registered = await getLocalProjectByPath(root);
    if (registered) return ok(registered);
  }

  return registerLocalProject(params, gitInfo);
}

export async function getLocalProjectPathStatus(path: string): Promise<ProjectPathStatus> {
  return withLease(runtimeManager.acquire(), async ({ files, git }) => {
    const pathEntry = await statAbsolute(files, path);
    if (!pathEntry.success) {
      const code = 'code' in pathEntry.error ? pathEntry.error.code : undefined;
      if (isFileNotFoundCode(code)) {
        return { isDirectory: false, isGitRepo: false };
      }
      return {
        isDirectory: false,
        isGitRepo: false,
        error: { type: 'inspect-failed', path, message: pathEntry.error.message },
      };
    }
    if (pathEntry.data.type !== 'directory') {
      return { isDirectory: false, isGitRepo: false, isFile: true };
    }

    const inspection = await git.inspectPath(path);
    if (inspection.kind === 'inspect-failed') {
      return {
        isDirectory: true,
        isGitRepo: false,
        error: { type: 'inspect-failed', path: inspection.path, message: inspection.message },
      };
    }
    return { isDirectory: true, isGitRepo: inspection.kind === 'repository' };
  });
}
