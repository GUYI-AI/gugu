import type { LibraryMcpProjectServer } from '@shared/mcp-library';
import type { LibrarySkill, ProjectSkill } from '@shared/skill-library';
import { createRPCController } from '@shared/lib/ipc/rpc';
import { listPlugins } from '../agents/plugin-registry';
import { mcpLibraryService } from '../mcp-library/service';
import { readProjects } from '../projects/operations/getProjects';
import { skillLibraryService } from './service';

function projectDir(projectId: string): string {
  const project = readProjects().find((one) => one.id === projectId);
  if (!project) throw new Error(`Project is unavailable on this device: ${projectId}`);
  return project.path;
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
  projects: async (): Promise<{ id: string; name: string }[]> => readProjects().map((one) => ({ id: one.id, name: one.name })),
  projectSkills: (projectId: string): Promise<ProjectSkill[]> => skillLibraryService.projectSkills(projectDir(projectId)),
  projectMcp: (projectId: string): Promise<LibraryMcpProjectServer[]> =>
    mcpLibraryService.projectServers(listPlugins().map((plugin) => plugin.metadata.id), projectDir(projectId)),
});
