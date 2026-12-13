import { noopLogger } from '@gugu/session-shared/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { replayFetch } from '../../../../tooling/fixtures/http/replay-fetch';
import searchJql from '../../../integrations/impl/jira/fixtures/search-jql.json';
import { provider } from './index';

// Fixtures are the example responses of Jira Cloud's REST API reference (v3); not recorded from a live site.

const issues = provider.behavior.issues;
if (!issues) throw new Error('Jira issues plugin has no issues behavior');

const host = {
  log: noopLogger,
  credentials: { siteUrl: 'https://acme.atlassian.net', email: 'mia@example.com', apiToken: 'jira-token' },
};
const SEARCH = 'https://acme.atlassian.net/rest/api/3/search/jql';
const FIELDS = ['summary', 'description', 'updated', 'project', 'status', 'assignee'];

describe('jira issues plugin', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('searches issues by text with JQL', async () => {
    const replay = replayFetch([{ method: 'POST', url: SEARCH, response: searchJql }]);

    const result = await issues.searchIssues(host, { searchTerm: 'order "flow"', limit: 5 });

    expect(result).toEqual({
      success: true,
      data: [
        {
          identifier: 'ED-1',
          title: 'Main order flow broken',
          url: 'https://acme.atlassian.net/browse/ED-1',
          description: 'Order entry fails when selecting supplier.\nSteps: open the form.',
          status: 'In Progress',
          assignees: ['Mia Krystof'],
          project: 'Edison Project',
          updatedAt: '2026-11-27T10:11:12.000+1100',
        },
        {
          identifier: 'ED-2',
          title: 'Supplier list empty',
          url: 'https://acme.atlassian.net/browse/ED-2',
          description: undefined,
          status: 'To Do',
          assignees: undefined,
          project: 'Edison Project',
          updatedAt: '2026-11-26T09:00:00.000+1100',
        },
      ],
    });
    replay.expectAllReplayed();
    expect(replay.requests[0]?.body).toEqual({
      jql: 'text ~ "order \\"flow\\"" ORDER BY updated DESC',
      maxResults: 5,
      fields: FIELDS,
    });
    expect(replay.requests[0]?.headers.get('content-type')).toBe('application/json');
  });

  it('matches an issue key as well as text', async () => {
    const replay = replayFetch([{ method: 'POST', url: SEARCH, response: { issues: [] } }]);

    await issues.searchIssues(host, { searchTerm: 'ED-1', limit: 5 });

    expect(replay.requests[0]?.body).toEqual(
      expect.objectContaining({ jql: '(key = "ED-1" OR text ~ "ED-1") ORDER BY updated DESC' })
    );
  });

  it('maps a forbidden search to a friendly error', async () => {
    replayFetch([
      { method: 'POST', url: SEARCH, status: 403, response: { errorMessages: ['You do not have permission.'] } },
    ]);

    const result = await issues.searchIssues(host, { searchTerm: 'order', limit: 5 });

    expect(result).toEqual({ success: false, error: expect.objectContaining({ type: 'auth_failed' }) });
  });
});
