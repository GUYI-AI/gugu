import { noopLogger } from '@gugu/session-shared/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { replayFetch } from '../../../../tooling/fixtures/http/replay-fetch';
import tasksSearch from '../../../integrations/impl/asana/fixtures/tasks-search.json';
import usersMe from '../../../integrations/impl/asana/fixtures/users-me.json';
import { provider } from './index';

// Fixtures are the example responses of Asana's REST API reference (api/1.0); not recorded from a live account.

const issues = provider.behavior.issues;
if (!issues) throw new Error('Asana issues plugin has no issues behavior');

const host = { log: noopLogger, credentials: { accessToken: 'asana_pat' } };
const USERS_ME =
  'https://app.asana.com/api/1.0/users/me?opt_fields=gid%2Cname%2Cworkspaces.gid%2Cworkspaces.name';
const SEARCH =
  'https://app.asana.com/api/1.0/workspaces/1331/tasks/search?text=catnip&resource_subtype=default_task&completed=false&limit=5' +
  '&opt_fields=name%2Cnotes%2Cpermalink_url%2Ccompleted%2Cmodified_at%2Cassignee.name%2Cprojects.name%2Cmemberships.section.name%2Cmemberships.project.name';

describe('asana issues plugin', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('searches open tasks in the first workspace', async () => {
    const replay = replayFetch([
      { url: USERS_ME, response: usersMe },
      { url: SEARCH, response: tasksSearch },
    ]);

    const result = await issues.searchIssues(host, { searchTerm: 'catnip', limit: 5 });

    expect(result).toEqual({
      success: true,
      data: [
        {
          identifier: '1204',
          displayIdentifier: null,
          title: 'Buy catnip',
          url: 'https://app.asana.com/0/resource/1204/list',
          description: 'Mittens really likes the stuff from Humboldt.',
          status: 'Next Actions',
          assignees: ['Greg Sanchez'],
          project: 'Stuff to buy',
          updatedAt: '2012-02-22T02:06:58.147Z',
        },
        {
          identifier: '1205',
          displayIdentifier: null,
          title: 'Feed the cat',
          url: 'https://app.asana.com/0/resource/1205/list',
          description: undefined,
          status: undefined,
          assignees: undefined,
          project: undefined,
          updatedAt: '2012-02-23T08:00:00.000Z',
        },
      ],
    });
    replay.expectAllReplayed();
    expect(replay.requests.every((request) => request.headers.get('authorization') === 'Bearer asana_pat')).toBe(true);
  });

  it('maps a rate-limited search to a friendly error', async () => {
    replayFetch([
      { url: USERS_ME, response: usersMe },
      { url: SEARCH, status: 429, response: { errors: [{ message: 'Rate limit exceeded' }] } },
    ]);

    const result = await issues.searchIssues(host, { searchTerm: 'catnip', limit: 5 });

    expect(result).toEqual({ success: false, error: expect.objectContaining({ type: 'rate_limited' }) });
  });
});
