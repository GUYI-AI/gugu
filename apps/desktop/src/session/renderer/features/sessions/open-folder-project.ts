import { rpcOn } from '@renderer/lib/ipc';
import { appState } from '@renderer/lib/stores/app-state-ref';
import { basenameFromAnyPath } from '@shared/path-name';

/**
 * The folder at `path` on that machine as one an agent can start in: the engine's workspace for it there (its existing
 * project's folder, or a new project made of it). This is the engine's own path registry, nothing on the account: no
 * group, no mount.
 */
export async function openFolderProject(machine: string | null, path: string) {
  const host = rpcOn(machine);
  const inspection = await host.projects.inspectProjectPath({ type: 'local', path });
  if (inspection.error) throw new Error(inspection.error.message);
  if (!inspection.isDirectory) throw new Error(path);
  const created = !inspection.existingProject;
  const projectId = inspection.existingProject?.id ?? await createProjectOn(machine, path);
  const result = await host.projects.listProjectFolders(projectId);
  if (!result.success) throw new Error(result.error.message);
  const folder = created
    ? result.data.find(({ kind }) => kind === 'root')
    : result.data.find((item) => item.path === path);
  if (!folder) throw new Error(path);
  return { projectId, folder };
}

/** A new engine project of that folder on that machine (named after the folder, no git init, no new directory). */
async function createProjectOn(machine: string | null, path: string): Promise<string> {
  const started = await appState.projects.startProjectCreation(
    machine ? { type: 'local', machine } : { type: 'local' },
    { mode: 'pick', path, name: basenameFromAnyPath(path) || path, initGitRepository: false, createDirectory: false, allowNonGit: true }
  );
  if (started.kind === 'existing') return started.projectId;
  const completion = await started.completion;
  if (!completion.success) throw new Error(path);
  if (machine) await appState.projects.ensureMounted(started.projectId);
  return started.projectId;
}
