import { rpcOn } from '@renderer/lib/ipc';
import { appState } from '@renderer/lib/stores/app-state-ref';
import { basenameFromAnyPath } from '@shared/path-name';
import { isMountedProject } from '@renderer/features/projects/stores/project-guards';

/**
 * The folder at `path` on that machine as one an agent can start in: the engine's workspace for it there (its existing
 * project's folder, or a new project made of it), open: an existing project whose last open failed (its folder was gone
 * then) is opened again now that the folder is there, and one that cannot be opened is an error, not a folder. This is
 * the engine's own path registry, nothing on the account: no group, no mount.
 */
export async function openFolderProject(machine: string | null, path: string) {
  const host = rpcOn(machine);
  const inspection = await host.projects.inspectProjectPath({ type: 'local', path });
  if (inspection.error) throw new Error(inspection.error.message);
  if (!inspection.isDirectory) throw new Error(path);
  const started = await appState.projects.startProjectCreation(
    machine ? { type: 'local', machine } : { type: 'local' },
    { mode: 'pick', path, name: basenameFromAnyPath(path) || path, initGitRepository: false, createDirectory: false, allowNonGit: true },
    { inspection }
  );
  const projectId = started.projectId;
  if (started.kind === 'creating') {
    const completion = await started.completion;
    if (!completion.success) throw new Error(path);
  }
  await appState.projects.ensureProjectLoaded(projectId);
  const project = appState.projects.projects.get(projectId);
  if (!project || !isMountedProject(project)) throw new Error(project?.error ?? path);
  const result = await host.projects.listProjectFolders(projectId);
  if (!result.success) throw new Error(result.error.message);
  const folder = started.kind === 'creating'
    ? result.data.find(({ kind }) => kind === 'root')
    : result.data.find((item) => item.path === (inspection.existingFolderPath ?? path));
  if (!folder) throw new Error(path);
  return { projectId, folder };
}
