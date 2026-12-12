import { noopLogger } from '@gugu/session-shared/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { replayFetch } from '../../../../tooling/fixtures/http/replay-fetch';
import userUnauthorized from './fixtures/user-unauthorized.json';
import user from './fixtures/user.json';
import { provider } from './index';

// user-unauthorized.json: recorded live from codeberg.org (GET /api/v1/user without a token), 2026-12-08.
// user.json: an example of Forgejo's `User` model from its API reference; not recorded (needs a token).

const auth = provider.behavior.auth;
if (!auth) throw new Error('Forgejo integration plugin has no auth behavior');

const host = { log: noopLogger };

describe('forgejo integration verify', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads the current user with the API token', async () => {
    const replay = replayFetch([{ url: 'https://forgejo.example.com/api/v1/user', response: user }]);

    const result = await auth.verify(host, {
      instanceUrl: 'https://forgejo.example.com/',
      apiToken: ' forgejo-token ',
    });

    expect(result).toEqual({
      connected: true,
      displayName: 'Jane Doe',
      displayDetail: '@jane (forgejo.example.com)',
      credentials: { instanceUrl: 'https://forgejo.example.com', apiToken: 'forgejo-token' },
    });
    replay.expectAllReplayed();
    expect(replay.requests[0]?.headers.get('authorization')).toBe('token forgejo-token');
  });

  it('maps a rejected token to an authentication error', async () => {
    replayFetch([{ url: 'https://codeberg.org/api/v1/user', status: 401, response: userUnauthorized }]);

    const result = await auth.verify(host, { instanceUrl: 'https://codeberg.org', apiToken: 'bad-token' });

    expect(result).toEqual({
      connected: false,
      error: expect.objectContaining({ type: 'auth_failed' }),
    });
  });
});
