import type { rpcOn } from '@renderer/lib/ipc';
import type { Project } from '@shared/projects';

type ProjectRpc = ReturnType<typeof rpcOn>['projects'];

/** Picking a known folder can claim a workspace, restore its project, or reattach its root. Both clients use these rules. */
export async function confirmProjectFolder(
  host: Pick<ProjectRpc, 'createProject' | 'attachProjectFolder'>,
  project: Project,
  choice: { path: string; name: string; automatic?: boolean },
  changed?: (projectId: string) => Promise<void>,
): Promise<void> {
  if ((project.kind === 'workspace' || project.archivedAt) && !choice.automatic) {
    const claimed = await host.createProject({ type: 'local', path: choice.path, name: choice.name, allowNonGit: true });
    if (!claimed.success) throw new Error(claimed.error.type);
    if (project.archivedAt) await changed?.(project.id);
  }
  if (project.rootFolderDetached && !project.archivedAt) {
    const attached = await host.attachProjectFolder(project.id, choice.path);
    if (!attached.success) throw new Error(attached.error.message);
    await changed?.(project.id);
  }
}
