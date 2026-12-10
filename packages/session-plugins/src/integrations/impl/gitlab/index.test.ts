import { noopLogger } from '@gugu/session-shared/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { replayFetch } from '../../../../tooling/fixtures/http/replay-fetch';
import userUnauthorized from './fixtures/user-unauthorized.json';
import user from './fixtures/user.json';
import { provider } from './index';

// user-unauthorized.json: recorded live from gitlab.com (GET /api/v4/user without a token), 2026-12-08.
// user.json: the example response of GitLab's Users API docs ("Get the current user"); not recorded (needs a token).

const auth = provider.behavior.auth;
if (!auth) throw new Error('GitLab integration plugin has no auth behavior');

const host = { log: noopLogger };

describe('gitlab integration verify', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads the current user with the access token', async () => {
    const replay = replayFetch([{ url: 'https://gitlab.example.com/api/v4/user', response: user }]);

    const result = await auth.verify(host, {
      instanceUrl: 'https://gitlab.example.com/',
      apiToken: ' glpat-token ',
    });

    expect(result).toEqual({
      connected: true,
      displayName: 'John Smith',
      displayDetail: '@john_smith (gitlab.example.com)',
      credentials: { instanceUrl: 'https://gitlab.example.com', apiToken: 'glpat-token' },
    });
    replay.expectAllReplayed();
    expect(replay.requests[0]?.headers.get('private-token')).toBe('glpat-token');
  });

  it('maps a rejected token to an authentication error', async () => {
    replayFetch([{ url: 'https://gitlab.com/api/v4/user', status: 401, response: userUnauthorized }]);

    const result = await auth.verify(host, { instanceUrl: 'https://gitlab.com', apiToken: 'bad-token' });

    expect(result).toEqual({
      connected: false,
      error: expect.objectContaining({ type: 'auth_failed' }),
    });
  });
});
