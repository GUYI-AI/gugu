// Fixtures follow Plain's GraphQL API reference (core-api.uk.plain.com/graphql/v1); they were not recorded from a
// live workspace.
import { noopLogger } from '@gugu/session-shared/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { replayFetch } from '../../../../tooling/fixtures/http/replay-fetch';
import graphqlError from '../../../integrations/impl/plain/fixtures/graphql-error.json';
import searchThreads from '../../../integrations/impl/plain/fixtures/search-threads.json';
import threadByRefNull from '../../../integrations/impl/plain/fixtures/thread-by-ref-null.json';
import threadByRef from '../../../integrations/impl/plain/fixtures/thread-by-ref.json';
import thread from '../../../integrations/impl/plain/fixtures/thread.json';
import { provider } from './index';

const PLAIN_API = 'https://core-api.uk.plain.com/graphql/v1';

const issues = provider.behavior.issues;
const getIssue = issues?.getIssue;
if (!issues || !getIssue) throw new Error('Plain issues plugin has no issues behavior');

const host = { log: noopLogger, credentials: { apiKey: 'plain_api_key' } };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('plain issues plugin', () => {
  it('searches threads', async () => {
    const replay = replayFetch([{ method: 'POST', url: PLAIN_API, response: searchThreads }]);

    const result = await issues.searchIssues(host, { searchTerm: 'refund', limit: 5 });

    expect(result).toEqual({
      success: true,
      data: [
        {
          identifier: 'T-512',
          title: 'Refund for order 1042',
          description: 'Hi, I was charged twice for my last order.',
          status: 'TODO',
          branchName: 'T-512-Refund for order 1042',
          updatedAt: '2026-12-02T14:30:00.000Z',
        },
      ],
    });
    replay.expectAllReplayed();
    expect(replay.requests[0]?.headers.get('authorization')).toBe('Bearer plain_api_key');
    expect(replay.requests[0]?.body).toEqual({
      query: expect.stringContaining('searchThreads(searchQuery: $searchQuery, first: $first)'),
      variables: { searchQuery: { term: 'refund' }, first: 5 },
    });
  });

  it('reads a thread by its ref, with its customer', async () => {
    const replay = replayFetch([{ method: 'POST', url: PLAIN_API, response: threadByRef }]);

    const result = await getIssue(host, { identifier: 'T-512' });

    expect(result).toEqual({
      success: true,
      data: {
        identifier: 'T-512',
        title: 'Refund for order 1042',
        description: 'Hi, I was charged twice for my last order.',
        status: 'TODO',
        branchName: 'T-512-Refund for order 1042',
        updatedAt: '2026-12-02T14:30:00.000Z',
        context:
          'Priority: High\nCustomer: Grace Hopper <grace@example.com>\n\nCustomer was charged twice for order 1042.',
      },
    });
    expect(replay.requests[0]?.body).toEqual({
      query: expect.stringContaining('threadByRef(ref: $ref)'),
      variables: { ref: 'T-512' },
    });
  });

  it('reads a thread by its id', async () => {
    const replay = replayFetch([{ method: 'POST', url: PLAIN_API, response: thread }]);

    const result = await getIssue(host, { identifier: 'th_01HD44FHMCDSSWE38N14FSYV6K' });

    expect(result).toEqual({
      success: true,
      data: expect.objectContaining({
        identifier: 'T-512',
        status: 'DONE',
        context: 'Priority: Normal\nCustomer: Grace Hopper',
      }),
    });
    expect(replay.requests[0]?.body).toEqual({
      query: expect.stringContaining('thread(threadId: $threadId)'),
      variables: { threadId: 'th_01HD44FHMCDSSWE38N14FSYV6K' },
    });
  });

  it('reports an unknown ref as not found', async () => {
    replayFetch([{ method: 'POST', url: PLAIN_API, response: threadByRefNull }]);

    const result = await getIssue(host, { identifier: 'T-9999' });

    expect(result).toEqual({
      success: false,
      error: { type: 'not_found_or_no_access', message: 'Plain thread not found: T-9999' },
    });
  });

  it('surfaces a GraphQL error from a search', async () => {
    replayFetch([{ method: 'POST', url: PLAIN_API, response: graphqlError }]);

    const result = await issues.searchIssues(host, { searchTerm: 'refund', limit: 20 });

    expect(result).toEqual({
      success: false,
      error: { type: 'generic', message: 'Variable "$searchQuery" got invalid value { term: 1 }.' },
    });
  });

  it('maps a server error to host_unreachable', async () => {
    replayFetch([{ method: 'POST', url: PLAIN_API, status: 502, response: { message: 'Bad Gateway' } }]);

    const result = await getIssue(host, { identifier: 'T-512' });

    expect(result).toEqual({
      success: false,
      error: { type: 'host_unreachable', message: 'Plain API is temporarily unavailable. Please try again.' },
    });
  });
});
