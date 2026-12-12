import { noopLogger } from '@gugu/session-shared/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { replayFetch } from '../../../../tooling/fixtures/http/replay-fetch';
import membersMe from './fixtures/members-me.json';
import { provider } from './index';

// Fixtures are the example responses of Trello's REST API reference (/1); not recorded from a live account.

const auth = provider.behavior.auth;
if (!auth) throw new Error('Trello integration plugin has no auth behavior');

const MEMBERS_ME = 'https://api.trello.com/1/members/me?fields=fullName%2Cusername&key=key&token=tok';

describe('trello integration verify', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('names the connection after the member', async () => {
    const replay = replayFetch([{ url: MEMBERS_ME, response: membersMe }]);

    const result = await auth.verify({ log: noopLogger }, { apiKey: ' key ', apiToken: 'tok' });

    expect(result).toEqual({
      connected: true,
      displayName: 'Bob Tester',
      displayDetail: '@bobtester',
      credentials: { apiKey: 'key', apiToken: 'tok' },
    });
    replay.expectAllReplayed();
  });

  it('maps authentication failures to a friendly error', async () => {
    replayFetch([{ url: MEMBERS_ME, status: 401, response: 'invalid key' }]);

    const result = await auth.verify({ log: noopLogger }, { apiKey: 'key', apiToken: 'tok' });

    expect(result).toEqual({
      connected: false,
      error: expect.objectContaining({ message: 'Trello authentication failed. Check your credentials.' }),
    });
  });
});
