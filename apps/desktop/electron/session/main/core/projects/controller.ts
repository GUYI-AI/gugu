import { createRPCController } from '@shared/lib/ipc/rpc';
import { createProject, inspectProjectPath } from './operations/createProject';
import { deleteProject } from './operations/deleteProject';
import { getProjects } from './operations/getProjects';
import { openProject } from './operations/openProject';
import { findRetainedProjectAtPath, inspectProjectRecovery, listUnavailableProjects, restoreProjectFolder } from './operations/project-recovery';
import {
  attachProjectFolder,
  detachProjectFolder,
  listProjectFolders,
} from './operations/project-folders';
import {
  acquireProjectWorkspace,
  releaseProjectWorkspace,
  acquireTaskDirectory,
} from './operations/project-workspace-lease';
import { countProjectsUsingGithubAccount } from './settings/count-projects-using-github-account';
import { projectSettingsService } from './settings/project-settings-service';
import { getAssistantProjectCleanupReport, migrateAssistantProject } from './operations/assistant-project-cleanup';

export const projectController = createRPCController({
  createProject,
  inspectProjectPath,
  listUnavailableProjects,
  findRetainedProjectAtPath,
  inspectProjectRecovery,
  restoreProjectFolder,
  getProjects,
  deleteProject,
  getAssistantProjectCleanupReport,
  migrateAssistantProject,
  getProjectSettingsPage: (projectId: string) =>
    projectSettingsService.getProjectSettingsPage(projectId),
  updateProjectSettings: (projectId, settings) =>
    projectSettingsService.updateProjectSettings(projectId, settings),
  patchProjectSettings: (projectId, patch) =>
    projectSettingsService.patchProjectSettings(projectId, patch),
  shareProjectSettingsToConfig: (projectId, request) =>
    projectSettingsService.shareProjectSettingsToConfig(projectId, request),
  countProjectsUsingGithubAccount,
  openProject,
  acquireProjectWorkspace,
  acquireTaskDirectory,
  releaseProjectWorkspace,
  // #7341 项目挂的文件夹(product spec「挂文件夹」)
  listProjectFolders,
  attachProjectFolder,
  detachProjectFolder,
});
