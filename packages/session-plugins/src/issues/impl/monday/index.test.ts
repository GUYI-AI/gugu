// Fixtures follow Monday's API reference (developer.monday.com, API version 2026-01); they were not recorded from a
// live account.
import { noopLogger } from '@gugu/session-shared/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { replayFetch } from '../../../../tooling/fixtures/http/replay-fetch';
import boardsItemsSearch from '../../../integrations/impl/monday/fixtures/boards-items-search.json';
import docExport from '../../../integrations/impl/monday/fixtures/doc-export.json';
import graphqlError from '../../../integrations/impl/monday/fixtures/graphql-error.json';
import itemWithDoc from '../../../integrations/impl/monday/fixtures/item-with-doc.json';
import itemsEmpty from '../../../integrations/impl/monday/fixtures/items-empty.json';
import { provider } from './index';

const MONDAY_API = 'https://api.monday.com/v2';

const issues = provider.behavior.issues;
const getIssue = issues?.getIssue;
if (!issues || !getIssue) throw new Error('Monday issues plugin has no issues behavior');

const host = { log: noopLogger, credentials: { apiToken: 'monday-token' } };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('monday issues plugin', () => {
  it('searches item names across boards, newest first', async () => {
    const replay = replayFetch([{ method: 'POST', url: MONDAY_API, response: boardsItemsSearch }]);

    const result = await issues.searchIssues(host, { searchTerm: 'checkout', limit: 5 });

    expect(result).toEqual({
      success: true,
      data: [
        {
          identifier: '9876543211',
          title: 'Checkout button misaligned',
          url: 'https://myteam.monday.com/boards/1234567891/pulses/9876543211',
          updatedAt: '2026-12-01T10:00:00Z',
        },
        {
          identifier: '9876543210',
          title: 'Checkout redesign',
          url: 'https://myteam.monday.com/boards/1234567890/pulses/9876543210',
          description: 'Rebuild the checkout flow.',
          updatedAt: '2026-11-20T08:15:00Z',
        },
      ],
    });
    replay.expectAllReplayed();
    const [request] = replay.requests;
    expect(request?.headers.get('authorization')).toBe('monday-token');
    expect(request?.body).toEqual({
      query: expect.stringContaining('items_page(limit: $limit, query_params: $queryParams)'),
      variables: {
        limit: 5,
        queryParams: {
          rules: [{ column_id: 'name', compare_value: ['checkout'], operator: 'contains_text' }],
          order_by: [{ column_id: '__last_updated__', direction: 'desc' }],
        },
      },
    });
  });

  it('reads an item with its updates and takes the description from its monday doc', async () => {
    const replay = replayFetch([
      { method: 'POST', url: MONDAY_API, response: itemWithDoc },
      { method: 'POST', url: MONDAY_API, response: docExport },
    ]);

    const result = await getIssue(host, { identifier: '9876543210' });

    expect(result).toEqual({
      success: true,
      data: {
        identifier: '9876543210',
        title: 'Checkout redesign',
        url: 'https://myteam.monday.com/boards/1234567890/pulses/9876543210',
        description: '# Checkout redesign\n\nMove payment to a single page.',
        updatedAt: '2026-11-20T08:15:00Z',
        context: '**Snir** (2026-11-21T09:00:00Z):\nDesign review is on Thursday.',
      },
    });
    replay.expectAllReplayed();
    expect(replay.requests[0]?.body).toEqual({
      query: expect.stringContaining('items(ids: $itemId)'),
      variables: { itemId: ['9876543210'] },
    });
    expect(replay.requests[1]?.body).toEqual({
      query: expect.stringContaining('export_markdown_from_doc(docId: $docId)'),
      variables: { docId: '7770001' },
    });
  });

  it('reports an unknown item as not found', async () => {
    replayFetch([{ method: 'POST', url: MONDAY_API, response: itemsEmpty }]);

    const result = await getIssue(host, { identifier: '1' });

    expect(result).toEqual({
      success: false,
      error: { type: 'not_found_or_no_access', message: 'Item 1 not found.' },
    });
  });

  it('surfaces a GraphQL error from a search', async () => {
    replayFetch([{ method: 'POST', url: MONDAY_API, response: graphqlError }]);

    const result = await issues.searchIssues(host, { searchTerm: 'checkout', limit: 20 });

    expect(result).toEqual({
      success: false,
      error: { type: 'generic', message: "Field 'nme' doesn't exist on type 'User'" },
    });
  });

  it('maps a rate-limited answer to rate_limited', async () => {
    replayFetch([
      {
        method: 'POST',
        url: MONDAY_API,
        status: 429,
        response: { errors: [{ message: 'Rate Limit Exceeded', extensions: { code: 'RATE_LIMIT_EXCEEDED' } }] },
      },
    ]);

    const result = await issues.searchIssues(host, { searchTerm: 'checkout', limit: 20 });

    expect(result).toEqual({ success: false, error: expect.objectContaining({ type: 'rate_limited' }) });
  });
});
