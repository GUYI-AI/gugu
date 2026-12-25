import { providerAccountRegistry } from '@main/core/provider-accounts/provider-account-registry-instance';
import type { ProjectProvider } from '@main/core/projects/project-provider';
import { events } from '@main/lib/events';
import { log } from '@main/lib/logger';
import { projectSettingsChangedChannel } from '@shared/core/projects/projectEvents';
import { ProjectGitHubAccountBackfillService } from './project-github-account-backfill';

export const projectGitHubAccountBackfillService = new ProjectGitHubAccountBackfillService(
  providerAccountRegistry
);

/** Binds a project that has no GitHub account yet to the one for its remote's host, if one is connected. */
export async function backfillGitHubAccount(provider: ProjectProvider): Promise<void> {
  try {
    const result = await projectGitHubAccountBackfillService.backfillProject(provider);
    // gugu #2328(GAP #4): backfill 转后台后 mount 返回先于回填落库,renderer 可能已读走
    // 无 githubAccountId 的设置——落库成功即广播变更,让读方缓存失效。
    if (result.status === 'updated') {
      events.emit(projectSettingsChangedChannel, { projectId: provider.projectId });
    }
  } catch (error) {
    log.warn('failed to backfill project GitHub account', {
      projectId: provider.projectId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
