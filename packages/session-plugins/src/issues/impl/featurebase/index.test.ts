import { noopLogger } from '@gugu/session-shared/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { replayFetch } from '../../../../tooling/fixtures/http/replay-fetch';
import postsList from '../../../integrations/impl/featurebase/fixtures/posts-list.json';
import { provider } from './index';

// Fixtures follow the response shapes of Featurebase's API reference (GET /v2/posts); not recorded from a live
// organization.

const issues = provider.behavior.issues;
if (!issues) throw new Error('Featurebase issues plugin has no issues behavior');

const host = { log: noopLogger, credentials: { apiKey: 'fb_key' } };

describe('featurebase issues plugin', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('searches posts, newest first', async () => {
    const replay = replayFetch([
      {
        url: 'https://do.featurebase.app/v2/posts?limit=5&sortBy=recent&sortOrder=desc&q=dark+mode',
        response: postsList,
      },
    ]);

    const result = await issues.searchIssues(host, { searchTerm: 'dark mode', limit: 5 });

    expect(result).toEqual({
      success: true,
      data: [
        {
          identifier: 'dark-mode-for-the-widget',
          title: 'Dark mode for the widget',
          url: 'https://feedback.example.com/p/dark-mode-for-the-widget',
          description: 'Our app is dark by default.\nThe feedback widget & changelog should follow it.',
          status: 'In Progress',
          project: 'UI, Widget',
          updatedAt: '2026-12-02T14:05:12.000Z',
        },
      ],
    });
    replay.expectAllReplayed();
  });

  it('maps a server failure to an unreachable host', async () => {
    replayFetch([
      {
        url: 'https://do.featurebase.app/v2/posts?limit=20&sortBy=recent&sortOrder=desc&q=x',
        status: 503,
        response: { message: 'Service Unavailable' },
      },
    ]);

    const result = await issues.searchIssues(host, { searchTerm: 'x', limit: 20 });

    expect(result).toEqual({ success: false, error: expect.objectContaining({ type: 'host_unreachable' }) });
  });
});
