import { noopLogger } from '@gugu/session-shared/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { replayFetch } from '../../../../tooling/fixtures/http/replay-fetch';
import issuesWithAssignee from '../../../integrations/impl/forgejo/fixtures/issues-with-assignee.json';
import issuesResponse from '../../../integrations/impl/forgejo/fixtures/issues.json';
import repoNotFound from '../../../integrations/impl/forgejo/fixtures/repo-not-found.json';
import { provider } from './index';

// Every fixture here was recorded live from codeberg.org without a token on 2026-12-08 (public repository
// forgejo/forgejo). issues.json is the whole page for q=teams, limit=2; issues-with-assignee.json is the one
// assigned issue out of the page for q=actions, limit=30.

const issues = provider.behavior.issues;
if (!issues) throw new Error('Forgejo issues plugin has no issues behavior');

const host = { log: noopLogger, credentials: { instanceUrl: 'https://codeberg.org', apiToken: 'forgejo-token' } };
const repositoryUrl = 'https://codeberg.org/forgejo/forgejo';
const searchUrl = (q: string, limit: number) =>
  `https://codeberg.org/api/v1/repos/forgejo/forgejo/issues?state=open&type=issues&q=${q}&sort=recentupdate&limit=${limit}`;

describe('forgejo issues plugin', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('searches the repository open issues', async () => {
    const replay = replayFetch([{ url: searchUrl('teams', 2), response: issuesResponse }]);

    const result = await issues.searchIssues(host, { repositoryUrl, searchTerm: 'teams', limit: 2 });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.map((issue) => issue.identifier)).toEqual(['#15523', '#15535']);
    expect(result.data[0]).toEqual({
      identifier: '#15523',
      title: 'bug: POST /orgs/{org}/teams without units returns 500 instead of 422',
      url: 'https://codeberg.org/forgejo/forgejo/issues/15523',
      description: issuesResponse[0]!.body,
      status: 'open',
      assignees: undefined,
      project: 'forgejo',
      updatedAt: '2026-12-07T16:33:27+01:00',
    });
    replay.expectAllReplayed();
    expect(replay.requests[0]?.headers.get('authorization')).toBe('token forgejo-token');
  });

  it('names the assignee by login when the full name is empty', async () => {
    replayFetch([{ url: searchUrl('actions', 30), response: issuesWithAssignee }]);

    const result = await issues.searchIssues(host, { repositoryUrl, searchTerm: 'actions', limit: 30 });

    expect(result).toEqual({
      success: true,
      data: [expect.objectContaining({ identifier: '#14678', assignees: ['famfo-cb'] })],
    });
  });

  it('reports a repository it cannot see as not found', async () => {
    replayFetch([
      {
        url: 'https://codeberg.org/api/v1/repos/forgejo/no-such-repo-deps2453/issues?state=open&type=issues&q=x&sort=recentupdate&limit=2',
        status: 404,
        response: repoNotFound,
      },
    ]);

    const result = await issues.searchIssues(host, {
      repositoryUrl: 'https://codeberg.org/forgejo/no-such-repo-deps2453',
      searchTerm: 'x',
      limit: 2,
    });

    expect(result).toEqual({ success: false, error: expect.objectContaining({ type: 'not_found_or_no_access' }) });
  });
});
