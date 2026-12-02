import type { AccountProject } from '@gugu/core/cloud/deviceProjects';
import { accountProjectsStore } from '@renderer/features/projects/stores/account-projects-store';

/** 账号下的项目(accountProjectsStore,归档的不列)。 */
export function accountProjects(): AccountProject[] {
  return accountProjectsStore.projects.filter((project) => !project.archived);
}
