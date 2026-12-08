import { err, ok } from '@gugu/session-shared';
import type { ConnectedIntegrationHostContext } from '../../../integrations/host';
import { readPlainCredentials } from '../../../integrations/impl/plain/client';
import { toPlainIntegrationError } from '../../../integrations/impl/plain/error';
import { clampIssueLimit, normalizeSearchTerm } from '../../helpers/provider-inputs';
import { defineIssuesPlugin, registerIssuesPluginBehavior } from '../../plugin';
import type {
  IssueGetOpts,
  IssueGetResult,
  IssueListResult,
  IssueSearchOpts,
} from '../../types';
import { formatPlainContext } from './context';
import { toIssueData } from './mapper';
import { queryPlainThread, searchPlainThreads } from './queries';

const SEARCH_MIN_LENGTH = 2;

async function searchIssues(
  host: ConnectedIntegrationHostContext,
  opts: IssueSearchOpts
): Promise<IssueListResult> {
  const term = normalizeSearchTerm(opts.searchTerm);
  if (term.length < SEARCH_MIN_LENGTH) return ok([]);
  const parsedCredentials = readPlainCredentials(host.credentials);
  if (!parsedCredentials.success) return err(parsedCredentials.error);
  const first = clampIssueLimit(opts.limit, 20, 100);
  try {
    const threads = await searchPlainThreads(parsedCredentials.data, term, first);
    return ok(threads.map(toIssueData));
  } catch (error) {
    host.log.warn('Plain searchIssues failed', { error });
    return err(toPlainIntegrationError(error, 'Failed to search Plain threads.'));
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
      message: 'Plain thread identifier is required.',
    });
  }
  const parsedCredentials = readPlainCredentials(host.credentials);
  if (!parsedCredentials.success) return err(parsedCredentials.error);
  try {
    const thread = await queryPlainThread(parsedCredentials.data, term);
    if (!thread) {
      return err({ type: 'not_found_or_no_access', message: `Plain thread not found: ${term}` });
    }
    return ok({ ...toIssueData(thread), context: formatPlainContext(thread) });
  } catch (error) {
    host.log.warn('Plain getIssue failed', { error });
    return err(toPlainIntegrationError(error, 'Failed to fetch Plain thread context.'));
  }
}

const plugin = defineIssuesPlugin({ integrationId: 'plain' }, { issues: {} }, {});

export const provider = registerIssuesPluginBehavior(plugin, {
  issues: { searchIssues, getIssue },
});
