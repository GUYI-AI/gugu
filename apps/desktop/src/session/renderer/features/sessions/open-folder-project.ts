import { rpcOn } from '@renderer/lib/ipc';
import { appState } from '@renderer/lib/stores/app-state-ref';
import { basenameFromAnyPath } from '@shared/path-name';
import { confirmProjectFolder } from '@renderer/features/projects/stores/confirm-project-folder';
import { ProjectPathConflictError } from '@renderer/features/projects/stores/project-creation-error';
import { isMountedProject } from '@renderer/features/projects/stores/project-guards';
import type { ProjectPathInspection } from '@shared/projects';

type Projects = ReturnType<typeof rpcOn>['projects'];

function selectedFolder(path: string) {
  return { mode: 'pick' as const, path, name: basenameFromAnyPath(path) || path, initGitRepository: false, createDirectory: false, allowNonGit: true };
}

async function withOpenedFolder(
  host: Pick<Projects, 'inspectProjectPath' | 'listProjectFolders'>,
  path: string,
  open: (choice: ReturnType<typeof selectedFolder>, inspection: ProjectPathInspection) => Promise<{ projectId: string; created: boolean }>,
) {
  const inspection = await host.inspectProjectPath({ type: 'local', path });
  if (inspection.error) throw new Error(inspection.error.message);
  if (!inspection.isDirectory) throw new Error(path);
  const { projectId, created } = await open(selectedFolder(path), inspection);
  const result = await host.listProjectFolders(projectId);
  if (!result.success) throw new Error(result.error.message);
  const folder = created
    ? result.data.find(({ kind }) => kind === 'root')
    : result.data.find((item) => item.path === (inspection.existingFolderPath ?? path));
  if (!folder) throw new Error(path);
  return { projectId, folder };
}

/** Open the workspace for the chosen folder; the desktop store sets up this window's mounted project UI as well. */
export function openFolderProject(machine: string | null, path: string) {
  return withOpenedFolder(rpcOn(machine).projects, path, async (choice, inspection) => {
    const started = await appState.projects.startProjectCreation(machine ? { type: 'local', machine } : { type: 'local' }, choice, { inspection });
    const projectId = started.projectId;
    if (started.kind === 'creating' && !(await started.completion).success) throw new Error(path);
    await appState.projects.ensureProjectLoaded(projectId);
    const project = appState.projects.projects.get(projectId);
    if (!project || !isMountedProject(project)) throw new Error(project?.error ?? path);
    return { projectId, created: started.kind === 'creating' };
  });
}

/** The phone uses the same owner-scoped project RPC and folder selection, without mounting a desktop window's stores. */
export function openFolderProjectOnHost(
  host: Pick<Projects, 'inspectProjectPath' | 'listProjectFolders' | 'createProject' | 'attachProjectFolder'>,
  path: string,
) {
  return withOpenedFolder(host, path, async (choice, inspection) => {
    let projectId: string;
    const existing = inspection.existingProject;
    if (existing) {
      await confirmProjectFolder(host, existing, choice);
      projectId = existing.id;
    } else {
      if (inspection.pathConflict) throw new ProjectPathConflictError(inspection.pathConflict);
      const { mode: _mode, ...registration } = choice;
      const registered = await host.createProject({ type: 'local', ...registration });
      if (!registered.success) throw new Error(registered.error.type);
      projectId = registered.data.id;
    }
    return { projectId, created: !existing };
  });
}
