// Fixtures follow Monday's API reference (developer.monday.com, API version 2026-01); they were not recorded from a
// live account.
import type { Logger } from '@gugu/session-shared/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { replayFetch } from '../../../../tooling/fixtures/http/replay-fetch';
import type { IntegrationHostContext } from '../../host';
import { MONDAY_API_ERROR_MESSAGES } from './error';
import graphqlError from './fixtures/graphql-error.json';
import me from './fixtures/me.json';
import unauthorized from './fixtures/unauthorized.json';
import { provider } from './index';

const MONDAY_API = 'https://api.monday.com/v2';

const logger: Logger = {
  level: 'error',
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  child: () => logger,
};

const auth = provider.behavior.auth;
if (!auth) throw new Error('Monday auth behavior is not registered.');

const host: IntegrationHostContext = { log: logger };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('monday integration verify', () => {
  it('validates the token against the Monday API and returns normalized credentials', async () => {
    const replay = replayFetch([{ method: 'POST', url: MONDAY_API, response: me }]);

    const result = await auth.verify(host, {
      apiToken: 'valid-token',
    });

    expect(result).toEqual({
      connected: true,
      displayName: 'My Team',
      displayDetail: 'Snir',
      credentials: { apiToken: 'valid-token' },
    });
    replay.expectAllReplayed();
    const [request] = replay.requests;
    expect(request?.headers.get('authorization')).toBe('valid-token');
    expect(request?.headers.get('api-version')).toBe('2026-01');
    expect(request?.body).toEqual({ query: 'query { me { id name account { name } } }' });
  });

  it('ignores stale board scope fields from older credentials', async () => {
    replayFetch([{ method: 'POST', url: MONDAY_API, response: me }]);

    const result = await auth.verify(host, {
      apiToken: 'valid-token',
      boardIds: ['123456'],
      boardUrls: 'https://myteam.monday.com/boards/123456',
    });

    expect(result).toEqual(
      expect.objectContaining({
        connected: true,
        credentials: { apiToken: 'valid-token' },
      })
    );
  });

  it('returns an error for an empty token', async () => {
    const replay = replayFetch([]);
    const result = await auth.verify(host, { apiToken: '  ' });

    expect(result).toEqual({
      connected: false,
      error: expect.objectContaining({ message: 'Monday.com API token cannot be empty.' }),
    });
    expect(replay.requests).toEqual([]);
  });

  it('surfaces the GraphQL error message for unclassified failures', async () => {
    replayFetch([{ method: 'POST', url: MONDAY_API, response: graphqlError }]);

    const result = await auth.verify(host, {
      apiToken: 'bad-token',
    });

    expect(result).toEqual({
      connected: false,
      error: { type: 'generic', message: "Field 'nme' doesn't exist on type 'User'" },
    });
  });

  it('returns a helpful authentication error when Monday rejects the token', async () => {
    replayFetch([{ method: 'POST', url: MONDAY_API, status: 401, response: unauthorized }]);

    const result = await auth.verify(host, {
      apiToken: 'bad-token',
    });

    expect(result).toEqual({
      connected: false,
      error: { type: 'auth_failed', message: MONDAY_API_ERROR_MESSAGES.AUTH_FAILED },
    });
  });
});
