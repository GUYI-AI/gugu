import { noopLogger } from '@gugu/session-shared/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { replayFetch } from '../../../../tooling/fixtures/http/replay-fetch';
import postsList from './fixtures/posts-list.json';
import unauthorized from './fixtures/unauthorized.json';
import { provider } from './index';

// Fixtures follow the response shapes of Featurebase's API reference (GET /v2/posts); not recorded from a live
// organization.

const auth = provider.behavior.auth;
if (!auth) throw new Error('Featurebase integration plugin has no auth behavior');

const host = { log: noopLogger };

describe('featurebase integration verify', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('checks the API key by listing one post', async () => {
    const replay = replayFetch([{ url: 'https://do.featurebase.app/v2/posts?limit=1', response: postsList }]);

    const result = await auth.verify(host, { apiKey: ' fb_key ' });

    expect(result).toEqual({ connected: true, credentials: { apiKey: 'fb_key' } });
    replay.expectAllReplayed();
    expect(replay.requests[0]?.headers.get('authorization')).toBe('Bearer fb_key');
    expect(replay.requests[0]?.headers.get('featurebase-version')).toBe('2026-01-01.nova');
  });

  it('maps a rejected key to an authentication error', async () => {
    replayFetch([{ url: 'https://do.featurebase.app/v2/posts?limit=1', status: 401, response: unauthorized }]);

    const result = await auth.verify(host, { apiKey: 'bad-key' });

    expect(result).toEqual({ connected: false, error: expect.objectContaining({ type: 'auth_failed' }) });
  });
});
