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
  bindProjectToGroup,
  ensureProjectGroup,
  listProjectGroupBindings,
  unbindProjectGroup,
} from './operations/project-groups';
import {
  acquireProjectWorkspace,
  releaseProjectWorkspace,
  acquireSessionDirectory,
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
  updateProjectSettings: (projectId: string, settings: Parameters<typeof projectSettingsService.updateProjectSettings>[1]) =>
    projectSettingsService.updateProjectSettings(projectId, settings),
  patchProjectSettings: (projectId: string, patch: Parameters<typeof projectSettingsService.patchProjectSettings>[1]) =>
    projectSettingsService.patchProjectSettings(projectId, patch),
  shareProjectSettingsToConfig: (projectId: string, request: Parameters<typeof projectSettingsService.shareProjectSettingsToConfig>[1]) =>
    projectSettingsService.shareProjectSettingsToConfig(projectId, request),
  countProjectsUsingGithubAccount,
  openProject,
  acquireProjectWorkspace,
  acquireSessionDirectory,
  releaseProjectWorkspace,
  // #7341 项目挂的文件夹(product spec「挂文件夹」)
  listProjectFolders,
  attachProjectFolder,
  detachProjectFolder,
  // #7341 第二步 项目跨设备:项目的跨设备身份 = 它的项目群(product spec「挂文件夹」)
  listProjectGroupBindings,
  ensureProjectGroup,
  bindProjectToGroup,
  unbindProjectGroup,
});
