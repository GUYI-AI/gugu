import { noopLogger } from '@gugu/session-shared/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { replayFetch } from '../../../../tooling/fixtures/http/replay-fetch';
import myself from './fixtures/myself.json';
import { provider } from './index';

// Fixtures are the example responses of Jira Cloud's REST API reference (v3); not recorded from a live site.

const auth = provider.behavior.auth;
if (!auth) throw new Error('Jira integration plugin has no auth behavior');

describe('jira integration verify', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads the current user with basic auth', async () => {
    const replay = replayFetch([{ url: 'https://acme.atlassian.net/rest/api/3/myself', response: myself }]);

    const result = await auth.verify(
      { log: noopLogger },
      { siteUrl: 'https://acme.atlassian.net/', email: 'mia@example.com', apiToken: 'jira-token' }
    );

    expect(result).toEqual({
      connected: true,
      displayName: 'Mia Krystof',
      displayDetail: 'mia@example.com (acme.atlassian.net)',
      credentials: { siteUrl: 'https://acme.atlassian.net', email: 'mia@example.com', apiToken: 'jira-token' },
    });
    replay.expectAllReplayed();
    expect(replay.requests[0]?.headers.get('authorization')).toBe(
      `Basic ${Buffer.from('mia@example.com:jira-token').toString('base64')}`
    );
  });

  it('maps authentication failures to a friendly error', async () => {
    replayFetch([
      {
        url: 'https://acme.atlassian.net/rest/api/3/myself',
        status: 401,
        response: { errorMessages: ['Client must be authenticated to access this resource.'] },
      },
    ]);

    const result = await auth.verify(
      { log: noopLogger },
      { siteUrl: 'https://acme.atlassian.net', email: 'mia@example.com', apiToken: 'bad' }
    );

    expect(result).toEqual({
      connected: false,
      error: expect.objectContaining({ message: 'Jira authentication failed. Check your credentials.' }),
    });
  });
});
