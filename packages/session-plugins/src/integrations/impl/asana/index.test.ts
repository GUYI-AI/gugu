import { noopLogger } from '@gugu/session-shared/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { replayFetch } from '../../../../tooling/fixtures/http/replay-fetch';
import usersMe from './fixtures/users-me.json';
import { provider } from './index';

// Fixtures are the example responses of Asana's REST API reference (api/1.0); not recorded from a live account.

const auth = provider.behavior.auth;
if (!auth) throw new Error('Asana integration plugin has no auth behavior');

const host = { log: noopLogger };
const USERS_ME =
  'https://app.asana.com/api/1.0/users/me?opt_fields=gid%2Cname%2Cworkspaces.gid%2Cworkspaces.name';

describe('asana integration verify', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('names the connection after the first workspace and the user', async () => {
    const replay = replayFetch([{ url: USERS_ME, response: usersMe }]);

    const result = await auth.verify(host, { accessToken: ' asana_pat ' });

    expect(result).toEqual({
      connected: true,
      displayName: 'My Company Workspace',
      displayDetail: 'Greg Sanchez',
      credentials: { accessToken: 'asana_pat' },
    });
    replay.expectAllReplayed();
    expect(replay.requests[0]?.headers.get('authorization')).toBe('Bearer asana_pat');
  });

  it('maps authentication failures to a friendly error', async () => {
    replayFetch([
      {
        url: USERS_ME,
        status: 401,
        response: { errors: [{ message: 'Not Authorized' }] },
      },
    ]);

    const result = await auth.verify(host, { accessToken: 'bad' });

    expect(result).toEqual({
      connected: false,
      error: expect.objectContaining({ message: 'Asana authentication failed. Check your credentials.' }),
    });
  });
});
