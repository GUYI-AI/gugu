import { rpcOn } from '@renderer/lib/ipc';
import { projectLinkDeps } from '@renderer/features/projects/project-link-deps';

/** The folder at `path` on that machine as one an agent can start in: its project's folder, or a new project made of it.
 *  `projectId` is the project that was opened or created (the one a group binds). */
export async function openFolderProject(machine: string | null, path: string) {
  const host = rpcOn(machine);
  const inspection = await host.projects.inspectProjectPath({ type: 'local', path });
  if (inspection.error) throw new Error(inspection.error.message);
  if (!inspection.isDirectory) throw new Error(path);
  const opened = inspection.existingProject
    ? { projectId: inspection.existingProject.id, created: false }
    : await projectLinkDeps('', () => 0).createProjectOn(machine, path);
  if (!opened) throw new Error(path);
  const result = await host.projects.listProjectFolders(opened.projectId);
  if (!result.success) throw new Error(result.error.message);
  const folder = opened.created
    ? result.data.find(({ kind }) => kind === 'root')
    : result.data.find((item) => item.path === path);
  if (!folder) throw new Error(path);
  return { projectId: opened.projectId, folder };
}
