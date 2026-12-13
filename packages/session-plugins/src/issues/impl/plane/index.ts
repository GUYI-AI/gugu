import { err, ok } from '@gugu/session-shared';
import { toIntegrationError } from '../../../integrations/helpers/error';
import type { ConnectedIntegrationHostContext } from '../../../integrations/host';
import { planeGet, readPlaneCredentials } from '../../../integrations/impl/plane/client';
import type {
  PlaneWorkItemDetail,
  PlaneWorkItemSearchItem,
} from '../../../integrations/impl/plane/types';
import { clampIssueLimit, normalizeSearchTerm } from '../../helpers/provider-inputs';
import { defineIssuesPlugin, registerIssuesPluginBehavior } from '../../plugin';
import type {
  IssueGetOpts,
  IssueGetResult,
  IssueListResult,
  IssueSearchOpts,
} from '../../types';
import { formatPlaneContext } from './context';
import { toIssueDetail, toSearchIssueData } from './mapper';

const SEARCH_MIN_LENGTH = 2;

async function searchIssues(
  host: ConnectedIntegrationHostContext,
  opts: IssueSearchOpts
): Promise<IssueListResult> {
  const term = normalizeSearchTerm(opts.searchTerm);
  if (term.length < SEARCH_MIN_LENGTH) return ok([]);
  const parsedCredentials = readPlaneCredentials(host.credentials);
  if (!parsedCredentials.success) return err(parsedCredentials.error);
  const requestedLimit = clampIssueLimit(opts.limit, 20, 100);
  try {
    const result = await planeGet<{ issues: PlaneWorkItemSearchItem[] }>(
      parsedCredentials.data,
      `/workspaces/${encodeURIComponent(parsedCredentials.data.workspaceSlug)}/work-items/search/`,
      { search: term, limit: requestedLimit }
    );
    return ok(
      result.issues
        .map((item) => toSearchIssueData(item, parsedCredentials.data))
        .slice(0, requestedLimit)
    );
  } catch (error) {
    host.log.warn('Plane searchIssues failed', { error });
    return err(toIntegrationError(error, 'Plane', 'Unable to search Plane work items.'));
  }
}

async function getIssue(
  host: ConnectedIntegrationHostContext,
  opts: IssueGetOpts
): Promise<IssueGetResult> {
  const term = normalizeSearchTerm(opts.identifier);
  if (!term) {
    return err({
      type: 'invalid_input',
      message: 'Plane work item identifier is required.',
    });
  }
  const parsedCredentials = readPlaneCredentials(host.credentials);
  if (!parsedCredentials.success) return err(parsedCredentials.error);
  try {
    const item = await planeGet<PlaneWorkItemDetail>(
      parsedCredentials.data,
      `/workspaces/${encodeURIComponent(parsedCredentials.data.workspaceSlug)}/work-items/${encodeURIComponent(term)}/`,
      { expand: 'assignees,state,project' }
    );
    return ok(toIssueDetail(item, parsedCredentials.data, formatPlaneContext(item)));
  } catch (error) {
    host.log.warn('Plane getIssue failed', { error });
    return err(toIntegrationError(error, 'Plane', 'Unable to fetch Plane work item context.'));
  }
}

const plugin = defineIssuesPlugin({ integrationId: 'plane' }, { issues: {} }, {});

export const provider = registerIssuesPluginBehavior(plugin, {
  issues: { searchIssues, getIssue },
});
