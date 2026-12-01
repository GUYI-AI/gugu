import type { LibraryMcpProjectServer } from '@shared/mcp-library';
import type { AppSkill, LibrarySkill, ProjectFolderReading, ProjectSkill } from '@shared/skill-library';
import { join } from 'node:path';
import { readExtensionSkills } from '../../../../extension-session-mcp';
import { extensionsService } from '../extensions/extensions-root';
import { createRPCController } from '@shared/lib/ipc/rpc';
import { listPlugins } from '../agents/plugin-registry';
import { mcpLibraryService } from '../mcp-library/service';
import { readProjects } from '../projects/operations/getProjects';
import { listProjectFolderRefs, type ProjectFolderRef } from '../projects/operations/project-folders';
import { skillLibraryService } from './service';

/** The project's folders on this machine: its root unless detached, then the attached ones (`listProjectFolderRefs`). */
async function eachFolder<T>(projectId: string, read: (dir: string) => Promise<T[]>): Promise<ProjectFolderReading<T>[]> {
  const folders: ProjectFolderRef[] | undefined = await listProjectFolderRefs(projectId);
  if (!folders) throw new Error(`Project is unavailable on this device: ${projectId}`);
  return Promise.all(folders.map(async ({ kind, path }) => ({ folder: { kind, path }, items: await read(path) })));
}

/**
 * 资源库 → 技能的读写,和市场「项目」组的只读读数(这台机器上的项目里各家项目级的技能、MCP)。
 * 别的机器经 `rpcOn(机器).skillLibrary.*` 问到它自己的这一个控制器:项目和目录都是那台机器的。
 */
export const skillLibraryController = createRPCController({
  list: (): Promise<LibrarySkill[]> => skillLibraryService.list(),
  setEnabled: (id: string, enabled: boolean): Promise<void> => skillLibraryService.setEnabled(id, enabled),
  addFolder: (path: string): Promise<LibrarySkill> => skillLibraryService.addFolder(path),
  remove: (id: string): Promise<void> => skillLibraryService.remove(id),
  /** The skills enabled Apps bring, read the way sessions read them (`readExtensionSkills`); listed, never toggled here. */
  appSkills: async (): Promise<AppSkill[]> => {
    const service = extensionsService();
    return service.list().extensions
      .filter(({ manifest }) => manifest.contributes.skills && service.isEnabled(manifest.id))
      .flatMap(({ manifest, rootDir }) => readExtensionSkills(manifest.id, join(rootDir, manifest.contributes.skills!), () => {})
        .map(({ name, description }) => ({ extensionId: manifest.id, app: manifest.name, name, description })));
  },
  projects: async (): Promise<{ id: string; name: string }[]> => readProjects().map((one) => ({ id: one.id, name: one.name })),
  projectSkills: (projectId: string): Promise<ProjectFolderReading<ProjectSkill>[]> =>
    eachFolder(projectId, (dir) => skillLibraryService.projectSkills(dir)),
  projectMcp: (projectId: string): Promise<ProjectFolderReading<LibraryMcpProjectServer>[]> =>
    eachFolder(projectId, (dir) => mcpLibraryService.projectServers(listPlugins().map((plugin) => plugin.metadata.id), dir)),
});
