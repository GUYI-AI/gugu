import { err, ok } from '@gugu/session-shared';
import { toIntegrationError } from '../../../integrations/helpers/error';
import type { ConnectedIntegrationHostContext } from '../../../integrations/host';
import { asanaGet, readAsanaCredentials } from '../../../integrations/impl/asana/client';
import type { AsanaTask, RawAsanaTask } from '../../../integrations/impl/asana/types';
import { clampIssueLimit, normalizeSearchTerm } from '../../helpers/provider-inputs';
import { defineIssuesPlugin, registerIssuesPluginBehavior } from '../../plugin';
import type { IssueListResult, IssueSearchOpts } from '../../types';
import { toAsanaTask, toIssueData } from './mapper';
import { resolveAsanaWorkspace } from './workspace-resolver';

const SESSION_OPT_FIELDS =
  'name,notes,permalink_url,completed,modified_at,assignee.name,projects.name,memberships.section.name,memberships.project.name';

async function searchIssues(
  host: ConnectedIntegrationHostContext,
  opts: IssueSearchOpts
): Promise<IssueListResult> {
  const term = normalizeSearchTerm(opts.searchTerm);
  if (!term) return ok([]);

  const parsedCredentials = readAsanaCredentials(host.credentials);
  if (!parsedCredentials.success) return err(parsedCredentials.error);
  const workspace = await resolveAsanaWorkspace(parsedCredentials.data);
  if (!workspace.success) return err(workspace.error);

  try {
    const response = await asanaGet<RawAsanaTask[]>(
      parsedCredentials.data,
      `/workspaces/${encodeURIComponent(workspace.data.gid)}/tasks/search`,
      {
        text: term,
        resource_subtype: 'default_task',
        completed: false,
        limit: clampIssueLimit(opts.limit, 20, 100),
        opt_fields: SESSION_OPT_FIELDS,
      }
    );

    return ok(
      (response.data ?? [])
        .map(toAsanaTask)
        .filter((session): session is AsanaTask => session !== null)
        .map(toIssueData)
    );
  } catch (error) {
    host.log.warn('Asana searchIssues failed', { error });
    return err(toIntegrationError(error, 'Asana', 'Unable to search Asana tasks.'));
  }
}

const plugin = defineIssuesPlugin({ integrationId: 'asana' }, { issues: {} }, {});

export const provider = registerIssuesPluginBehavior(plugin, {
  issues: { searchIssues },
});
