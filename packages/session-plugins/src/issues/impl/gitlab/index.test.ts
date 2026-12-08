import { noopLogger } from '@gugu/session-shared/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { replayFetch } from '../../../../tooling/fixtures/http/replay-fetch';
import issuesResponse from '../../../integrations/impl/gitlab/fixtures/issues.json';
import projectNotFound from '../../../integrations/impl/gitlab/fixtures/project-not-found.json';
import project from '../../../integrations/impl/gitlab/fixtures/project.json';
import { provider } from './index';

// Every fixture here was recorded live from gitlab.com without a token on 2026-12-08 (public project
// gitlab-org/gitlab-runner); issues.json is the first page of the search below, per_page=2.

const issues = provider.behavior.issues;
if (!issues) throw new Error('GitLab issues plugin has no issues behavior');

const host = { log: noopLogger, credentials: { instanceUrl: 'https://gitlab.com', apiToken: 'glpat-token' } };
const repositoryUrl = 'https://gitlab.com/gitlab-org/gitlab-runner';

describe('gitlab issues plugin', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('resolves the project from the repository, then searches its open issues', async () => {
    const replay = replayFetch([
      { url: 'https://gitlab.com/api/v4/projects/gitlab-org%2Fgitlab-runner', response: project },
      {
        url: 'https://gitlab.com/api/v4/projects/250833/issues?state=opened&search=cache&in=title%2Cdescription&order_by=updated_at&sort=desc&per_page=2',
        response: issuesResponse,
      },
    ]);

    const result = await issues.searchIssues(host, { repositoryUrl, searchTerm: 'cache', limit: 2 });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data).toHaveLength(2);
    expect(result.data[0]).toEqual({
      identifier: '#39029',
      title: 'Unchecking "Use separate caches for protected branches" setting doesn\'t work after runner upgrade to 18.3',
      url: 'https://gitlab.com/gitlab-org/gitlab-runner/-/work_items/39029',
      description: issuesResponse[0]!.description,
      status: 'opened',
      assignees: ['Ashvin Sharma'],
      project: 'gitlab-runner',
      updatedAt: '2026-12-07T16:10:51.990Z',
    });
    expect(result.data[1]).toEqual(
      expect.objectContaining({ identifier: '#40785', assignees: undefined, project: 'gitlab-runner' })
    );
    replay.expectAllReplayed();
    expect(replay.requests.map((request) => request.headers.get('private-token'))).toEqual([
      'glpat-token',
      'glpat-token',
    ]);
  });

  it('reports a project it cannot see as not found', async () => {
    replayFetch([
      {
        url: 'https://gitlab.com/api/v4/projects/gitlab-org%2Fno-such-project-deps2453',
        status: 404,
        response: projectNotFound,
      },
    ]);

    const result = await issues.searchIssues(host, {
      repositoryUrl: 'https://gitlab.com/gitlab-org/no-such-project-deps2453',
      searchTerm: 'cache',
      limit: 2,
    });

    expect(result).toEqual({ success: false, error: expect.objectContaining({ type: 'not_found_or_no_access' }) });
  });
});
