// Fixtures follow Plain's GraphQL API reference (core-api.uk.plain.com/graphql/v1); they were not recorded from a
// live workspace.
import type { Logger } from '@gugu/session-shared/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { replayFetch } from '../../../../tooling/fixtures/http/replay-fetch';
import type { IntegrationHostContext } from '../../host';
import graphqlError from './fixtures/graphql-error.json';
import threads from './fixtures/threads.json';
import unauthorized from './fixtures/unauthorized.json';
import { provider } from './index';

const PLAIN_API = 'https://core-api.uk.plain.com/graphql/v1';

const logger: Logger = {
  level: 'error',
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  child: () => logger,
};

const auth = provider.behavior.auth;
if (!auth) throw new Error('Plain auth behavior is not registered.');

const host: IntegrationHostContext = { log: logger };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('plain integration verify', () => {
  it('validates the API key against threads and returns normalized credentials', async () => {
    const replay = replayFetch([{ method: 'POST', url: PLAIN_API, response: threads }]);

    const result = await auth.verify(host, { apiKey: 'plain_api_key' });

    expect(result).toEqual({
      connected: true,
      credentials: { apiKey: 'plain_api_key' },
    });
    replay.expectAllReplayed();
    const [request] = replay.requests;
    expect(request?.headers.get('authorization')).toBe('Bearer plain_api_key');
    expect(request?.body).toEqual({
      query: expect.stringContaining('threads(first: $first)'),
      variables: { first: 1 },
    });
  });

  it('returns an error for an empty API key', async () => {
    const replay = replayFetch([]);
    const result = await auth.verify(host, { apiKey: '  ' });

    expect(result).toEqual({
      connected: false,
      error: expect.objectContaining({ message: 'Plain API key cannot be empty.' }),
    });
    expect(replay.requests).toEqual([]);
  });

  it('reports a rejected key as an authentication failure', async () => {
    replayFetch([{ method: 'POST', url: PLAIN_API, status: 401, response: unauthorized }]);

    const result = await auth.verify(host, { apiKey: 'bad-key' });

    expect(result).toEqual({
      connected: false,
      error: { type: 'auth_failed', message: 'Plain authentication failed. Check your API key.' },
    });
  });

  it('surfaces GraphQL errors as their message', async () => {
    replayFetch([{ method: 'POST', url: PLAIN_API, response: graphqlError }]);

    const result = await auth.verify(host, { apiKey: 'plain_api_key' });

    expect(result).toEqual({
      connected: false,
      error: { type: 'generic', message: 'Variable "$searchQuery" got invalid value { term: 1 }.' },
    });
  });
});
