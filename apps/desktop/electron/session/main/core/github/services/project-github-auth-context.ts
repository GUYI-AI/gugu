import type { Result } from '@gugu/session-shared';
import type { GitHubApiAuthContext } from '@main/core/github/services/github-api-auth-service';
import { projectManager } from '@main/core/projects/project-manager';
import { log } from '@main/lib/logger';
import {
  ProjectGitHubAuthContextResolver,
  type ProjectGitHubAuthContextError,
} from './project-github-auth-context-resolver';
import { backfillGitHubAccount } from './project-github-account-backfill-instance';

export type { ProjectGitHubAuthContextError } from './project-github-auth-context-resolver';

const projectGitHubAuthContextResolver = new ProjectGitHubAuthContextResolver({
  projects: projectManager,
  logger: log,
});

export async function resolveProjectGitHubAuthContext(
  projectId: string
): Promise<Result<GitHubApiAuthContext, ProjectGitHubAuthContextError>> {
  const resolved = await projectGitHubAuthContextResolver.resolve(projectId);
  if (resolved.success || resolved.error.type !== 'unconfigured') return resolved;
  // A project is bound when it is opened; an account connected since then is bound here, not at the next start.
  const project = projectManager.getProject(projectId);
  if (!project) return resolved;
  await backfillGitHubAccount(project);
  return projectGitHubAuthContextResolver.resolve(projectId);
}
