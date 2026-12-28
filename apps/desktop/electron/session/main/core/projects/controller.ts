import { createRPCController } from '@shared/lib/ipc/rpc';
import { createProject, inspectProjectPath } from './operations/createProject';
import { deleteProject } from './operations/deleteProject';
import { getProjects } from './operations/getProjects';
import { openProject } from './operations/openProject';
import {
  attachProjectFolder,
  listProjectFolders,
} from './operations/project-folders';
import {
  acquireProjectWorkspace,
  releaseProjectWorkspace,
} from './operations/project-workspace-lease';
import { countProjectsUsingGithubAccount } from './settings/count-projects-using-github-account';
import { projectSettingsService } from './settings/project-settings-service';

export const projectController = createRPCController({
  createProject,
  inspectProjectPath,
  getProjects,
  deleteProject,
  getProjectSettingsPage: (projectId: string) =>
    projectSettingsService.getProjectSettingsPage(projectId),
  patchProjectSettings: (projectId: string, patch: Parameters<typeof projectSettingsService.patchProjectSettings>[1]) =>
    projectSettingsService.patchProjectSettings(projectId, patch),
  countProjectsUsingGithubAccount,
  openProject,
  acquireProjectWorkspace,
  releaseProjectWorkspace,
  // #7341 项目挂的文件夹(product spec「挂文件夹」)
  listProjectFolders,
  attachProjectFolder,
});
