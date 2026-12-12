import { err, ok } from '@gugu/session-shared';
import { toIntegrationError } from '../../../integrations/helpers/error';
import { resolveRemoteRepository } from '../../../integrations/helpers/repository-remote';
import type { ConnectedIntegrationHostContext } from '../../../integrations/host';
import { forgejoGet, readForgejoCredentials } from '../../../integrations/impl/forgejo/client';
import type { ForgejoIssue } from '../../../integrations/impl/forgejo/types';
import { clampIssueLimit, normalizeSearchTerm } from '../../helpers/provider-inputs';
import { defineIssuesPlugin, registerIssuesPluginBehavior } from '../../plugin';
import type { IssueListResult, IssueSearchOpts } from '../../types';
import { toIssueData } from './mapper';

async function searchIssues(
  host: ConnectedIntegrationHostContext,
  opts: IssueSearchOpts
): Promise<IssueListResult> {
  const term = normalizeSearchTerm(opts.searchTerm);
  if (!term) return ok([]);

  const parsedCredentials = readForgejoCredentials(host.credentials);
  if (!parsedCredentials.success) return err(parsedCredentials.error);

  const repository = resolveRemoteRepository(
    opts.repositoryUrl,
    parsedCredentials.data.instanceUrl,
    'Forgejo'
  );
  if (!repository.success) return err(repository.error);

  try {
    const { owner, repo } = repository.data;
    const issues = await forgejoGet<ForgejoIssue[]>(
      parsedCredentials.data,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`,
      {
        state: 'open',
        type: 'issues',
        q: term,
        sort: 'recentupdate',
        limit: clampIssueLimit(opts.limit, 20, 100),
      }
    );

    return ok(issues.map((issue) => toIssueData(issue, repo)));
  } catch (error) {
    host.log.warn('Forgejo searchIssues failed', { error });
    return err(toIntegrationError(error, 'Forgejo', 'Unable to search Forgejo issues.'));
  }
}

const plugin = defineIssuesPlugin(
  { integrationId: 'forgejo' },
  { issues: { requiredInputs: ['repositoryUrl'] } },
  {}
);

export const provider = registerIssuesPluginBehavior(plugin, {
  issues: { searchIssues },
});
