import { egress } from '@gugu/core/shared/egress';
import type { Logger } from '@gugu/session-shared/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { replayFetch } from '../../../../tooling/fixtures/http/replay-fetch';
import type { ConnectedIntegrationHostContext } from '../../../integrations/host';
import card from '../../../integrations/impl/trello/fixtures/card.json';
import memberBoards from '../../../integrations/impl/trello/fixtures/member-boards.json';
import memberOrganizations from '../../../integrations/impl/trello/fixtures/member-organizations.json';
import organizationBoards from '../../../integrations/impl/trello/fixtures/organization-boards.json';
import search from '../../../integrations/impl/trello/fixtures/search.json';
import { provider } from './index';

// Fixtures are the example responses of Trello's REST API reference (/1); not recorded from a live account.

const logger: Logger = {
  level: 'error',
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  child: () => logger,
};

const issues = provider.behavior.issues;
if (!issues?.getIssue) throw new Error('Trello issues behavior is not registered.');
const getIssue = issues.getIssue;

const CREDENTIALS = { apiKey: 'key', apiToken: 'tok' };
const AUTH = 'key=key&token=tok';
const API = 'https://api.trello.com/1';
const MEMBER_BOARDS = `${API}/members/me/boards?filter=open&fields=name%2Cclosed%2CdateLastActivity&${AUTH}`;
const MEMBER_ORGANIZATIONS = `${API}/members/me/organizations?filter=members&fields=id&${AUTH}`;
const ORGANIZATION_BOARDS = `${API}/organizations/5abbe4b7ddc1b351ef961420/boards?filter=open&fields=name%2Cclosed%2CdateLastActivity&${AUTH}`;
const CARD_FIELDS = 'name%2Cdesc%2Curl%2CshortLink%2CdateLastActivity';

function searchUrl(idBoards: string, limit = 20): string {
  return (
    `${API}/search?query=login&idBoards=${encodeURIComponent(idBoards)}&modelTypes=cards&board_fields=name` +
    `&card_fields=${CARD_FIELDS}&cards_limit=${limit}&card_board=true&partial=true&${AUTH}`
  );
}

function host(
  credentials: ConnectedIntegrationHostContext['credentials']
): ConnectedIntegrationHostContext {
  return { log: logger, credentials };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('trello issues plugin', () => {
  describe('board discovery (search scope)', () => {
    it('leaves closed boards out and orders the scope by last activity', async () => {
      const replay = replayFetch([
        { url: MEMBER_BOARDS, response: memberBoards },
        { url: MEMBER_ORGANIZATIONS, response: memberOrganizations },
        { url: ORGANIZATION_BOARDS, response: organizationBoards },
        { url: searchUrl('5abbe4b7ddc1b351ef961430,5abbe4b7ddc1b351ef961414'), response: search },
      ]);

      const result = await issues.searchIssues(host(CREDENTIALS), { searchTerm: 'login', limit: 20 });

      expect(result).toEqual({
        success: true,
        data: [
          {
            identifier: 'aBcD1234',
            title: 'Fix login bug',
            url: 'https://trello.com/c/aBcD1234/1-fix-login-bug',
            description: 'Steps to reproduce...',
            project: 'Sprint Board',
            updatedAt: '2026-05-20T10:00:00.000Z',
          },
        ],
      });
      replay.expectAllReplayed();
    });

    it('scopes the search to the 20 most recently active boards when more are available', async () => {
      const boards = Array.from({ length: 25 }, (_, index) => ({
        id: `board-${index}`,
        name: `Board ${index}`,
        closed: false,
        // Ascending activity: board-24 is the most recent, board-0 through board-4 fall off.
        dateLastActivity: `2026-05-${String(index + 1).padStart(2, '0')}T10:00:00.000Z`,
      }));
      const scoped = boards.slice(5).reverse().map((board) => board.id).join(',');
      const replay = replayFetch([
        { url: MEMBER_BOARDS, response: boards },
        { url: MEMBER_ORGANIZATIONS, response: [] },
        { url: searchUrl(scoped), response: { cards: [] } },
      ]);

      await issues.searchIssues(host(CREDENTIALS), { searchTerm: 'login', limit: 20 });

      replay.expectAllReplayed();
    });

    it('surfaces the underlying error message when an API request fails', async () => {
      vi.spyOn(egress, 'fetch').mockRejectedValue(new Error('Rate limit exceeded'));

      const result = await issues.searchIssues(host(CREDENTIALS), { searchTerm: 'login', limit: 20 });

      expect(result).toEqual({
        success: false,
        error: { type: 'generic', message: 'Rate limit exceeded' },
      });
    });

    it('returns an invalid input error when the host provides no credentials', async () => {
      const replay = replayFetch([]);
      const result = await issues.searchIssues(host({}), { searchTerm: 'login', limit: 20 });

      expect(result).toEqual({
        success: false,
        error: { type: 'invalid_input', message: 'Trello API key and token cannot be empty.' },
      });
      expect(replay.requests).toEqual([]);
    });
  });

  describe('searchIssues', () => {
    it('returns no results for an empty search term without querying Trello', async () => {
      const replay = replayFetch([]);
      const result = await issues.searchIssues(host(CREDENTIALS), { searchTerm: '   ', limit: 20 });

      expect(result).toEqual({ success: true, data: [] });
      expect(replay.requests).toEqual([]);
    });

    it('returns no search results when no boards are discovered', async () => {
      const replay = replayFetch([
        { url: MEMBER_BOARDS, response: [] },
        { url: MEMBER_ORGANIZATIONS, response: [] },
      ]);

      const result = await issues.searchIssues(host(CREDENTIALS), { searchTerm: 'login', limit: 20 });

      expect(result).toEqual({ success: true, data: [] });
      replay.expectAllReplayed();
    });

    it('maps an unauthorized search to a friendly error', async () => {
      replayFetch([
        { url: MEMBER_BOARDS, status: 401, response: 'invalid token' },
        { url: MEMBER_ORGANIZATIONS, status: 401, response: 'invalid token' },
      ]);

      const result = await issues.searchIssues(host(CREDENTIALS), { searchTerm: 'login', limit: 20 });

      expect(result).toEqual({ success: false, error: expect.objectContaining({ type: 'auth_failed' }) });
    });
  });

  describe('getIssue', () => {
    it('returns the card with comments and checklists as context', async () => {
      const replay = replayFetch([
        {
          url: `${API}/cards/aBcD1234?fields=${CARD_FIELDS}&actions=commentCard&checklists=all&board=true&board_fields=name&${AUTH}`,
          response: card,
        },
      ]);

      const result = await getIssue(host(CREDENTIALS), { identifier: 'aBcD1234' });

      expect(result).toEqual({
        success: true,
        data: {
          identifier: 'aBcD1234',
          title: 'Fix login bug',
          url: 'https://trello.com/c/aBcD1234/1-fix-login-bug',
          description: 'Steps to reproduce...',
          project: 'Sprint Board',
          updatedAt: '2026-05-20T10:00:00.000Z',
          context:
            'Checklist: Steps\n- [x] Reproduce locally\n- [ ] Write regression test\n\n' +
            '**Jan** (2026-05-19T09:00:00.000Z):\nStarted investigating the auth flow.',
        },
      });
      replay.expectAllReplayed();
    });
  });
});
