import { noopLogger } from '@gugu/session-shared/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { replayFetch } from '../../../../tooling/fixtures/http/replay-fetch';
import workItemDetail from '../../../integrations/impl/plane/fixtures/work-item-detail.json';
import workItemsSearch from '../../../integrations/impl/plane/fixtures/work-items-search.json';
import { provider } from './index';

// Fixtures are the response shapes of Plane's REST API reference (api/v1); not recorded from a live workspace.

const issues = provider.behavior.issues;
const getIssue = issues?.getIssue;
if (!issues || !getIssue) throw new Error('Plane issues plugin has no issues behavior');

const host = {
  log: noopLogger,
  credentials: { apiBaseUrl: 'https://api.plane.so', workspaceSlug: 'my-team', apiKey: 'plane_api_token' },
};

describe('plane issues plugin', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('searches the workspace work items', async () => {
    const replay = replayFetch([
      {
        url: 'https://api.plane.so/api/v1/workspaces/my-team/work-items/search/?search=bernoulli&limit=5',
        response: workItemsSearch,
      },
    ]);

    const result = await issues.searchIssues(host, { searchTerm: 'bernoulli', limit: 5 });

    expect(result).toEqual({
      success: true,
      data: [
        {
          identifier: 'ENG-42',
          title: 'Bernoulli numbers program',
          url: 'https://app.plane.so/my-team/browse/ENG-42',
          project: 'ENG',
        },
      ],
    });
    replay.expectAllReplayed();
    expect(replay.requests[0]?.headers.get('x-api-key')).toBe('plane_api_token');
  });

  it('reads one work item with its assignees, state and project', async () => {
    const replay = replayFetch([
      {
        url: 'https://api.plane.so/api/v1/workspaces/my-team/work-items/ENG-42/?expand=assignees%2Cstate%2Cproject',
        response: workItemDetail,
      },
    ]);

    const result = await getIssue(host, { identifier: 'ENG-42' });

    expect(result).toEqual({
      success: true,
      data: {
        identifier: 'ENG-42',
        title: 'Bernoulli numbers program',
        url: 'https://app.plane.so/my-team/browse/ENG-42',
        description: 'Write the note G program.',
        updatedAt: '2026-12-01T16:03:10.118000Z',
        status: 'In Progress',
        assignees: ['ada'],
        project: 'Analytical Engine',
        context: 'Priority: high\n\nWrite the note G program.',
      },
    });
    replay.expectAllReplayed();
  });

  it('maps a missing work item to not found', async () => {
    replayFetch([
      {
        url: 'https://api.plane.so/api/v1/workspaces/my-team/work-items/ENG-404/?expand=assignees%2Cstate%2Cproject',
        status: 404,
        response: { error: 'Issue not found' },
      },
    ]);

    const result = await getIssue(host, { identifier: 'ENG-404' });

    expect(result).toEqual({ success: false, error: expect.objectContaining({ type: 'not_found_or_no_access' }) });
  });
});
