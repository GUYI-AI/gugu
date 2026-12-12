import { afterEach, describe, expect, it, vi } from 'vitest';
import { replayFetch } from '../../../../tooling/fixtures/http/replay-fetch';
import type { IntegrationHostContext } from '../../host';
import projectsList from './fixtures/projects-list.json';
import usersMe from './fixtures/users-me.json';
import { provider } from './index';

// Fixtures are the response shapes of Plane's REST API reference (api/v1); not recorded from a live workspace.

const auth = provider.behavior.auth;
if (!auth) throw new Error('Plane integration plugin has no auth behavior');

const host: IntegrationHostContext = {
  log: {
    level: 'error',
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
    child: () => host.log,
  },
};

describe('plane integration verify', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects invalid API base URLs before making any request', async () => {
    const replay = replayFetch([]);
    const result = await auth.verify(host, {
      apiBaseUrl: 'plane.example.com',
      workspaceSlug: 'my-team',
      apiKey: 'token',
    });

    expect(result).toEqual({
      connected: false,
      error: expect.objectContaining({ message: 'A valid Plane API base URL is required.' }),
    });
    expect(replay.requests).toEqual([]);
  });

  it('validates and returns normalized self-hosted credentials', async () => {
    const replay = replayFetch([
      { url: 'https://plane.example.com/api/v1/users/me/', response: usersMe },
      { url: 'https://plane.example.com/api/v1/workspaces/my-team/projects/?limit=1', response: projectsList },
    ]);

    const result = await auth.verify(host, {
      apiBaseUrl: 'https://plane.example.com/',
      workspaceSlug: 'my-team',
      apiKey: ' plane_api_token ',
    });

    expect(result).toEqual({
      connected: true,
      displayName: 'ada',
      displayDetail: 'my-team on plane.example.com',
      credentials: {
        apiBaseUrl: 'https://plane.example.com',
        workspaceSlug: 'my-team',
        apiKey: 'plane_api_token',
      },
    });
    replay.expectAllReplayed();
    expect(replay.requests.map((request) => request.headers.get('x-api-key'))).toEqual([
      'plane_api_token',
      'plane_api_token',
    ]);
  });

  it('falls back to the full name, then the email, for the display name', async () => {
    replayFetch([
      { url: 'https://api.plane.so/api/v1/users/me/', response: { ...usersMe, display_name: '' } },
      { url: 'https://api.plane.so/api/v1/workspaces/my-team/projects/?limit=1', response: projectsList },
      { url: 'https://api.plane.so/api/v1/users/me/', response: { email: 'ada@example.com' } },
      { url: 'https://api.plane.so/api/v1/workspaces/my-team/projects/?limit=1', response: projectsList },
    ]);
    const credentials = { apiBaseUrl: 'https://api.plane.so', workspaceSlug: 'my-team', apiKey: 'stored-token' };

    expect(await auth.verify(host, credentials)).toEqual(
      expect.objectContaining({ connected: true, displayName: 'Ada Lovelace', displayDetail: 'my-team on api.plane.so' })
    );
    expect(await auth.verify(host, credentials)).toEqual(
      expect.objectContaining({ connected: true, displayName: 'ada@example.com' })
    );
  });

  it('maps authentication failures to a friendly error', async () => {
    replayFetch([
      {
        url: 'https://api.plane.so/api/v1/users/me/',
        status: 401,
        response: { detail: 'Given API token is not valid' },
      },
    ]);

    const result = await auth.verify(host, {
      apiBaseUrl: 'https://api.plane.so',
      workspaceSlug: 'my-team',
      apiKey: 'bad-token',
    });

    expect(result).toEqual({
      connected: false,
      error: expect.objectContaining({ message: 'Plane authentication failed. Check your credentials.' }),
    });
  });
});
