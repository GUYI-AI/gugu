import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { egress, type EgressFetchInit } from '@gugu/core/shared/egress';
import { ChatFolderReadError, readDocumentText } from './chat-folder-text';

/**
 * A text document's text is read through the attachments function (`file-download`), on every installation: the function
 * asks the document service where there is one, else answers the row's text. The client never asks the service itself.
 */
const ITEM = '44444444-4444-4444-8444-444444444444';
const AGENT = '22222222-2222-4222-8222-222222222222';
type Sent = { url: string; method: string; bearer: string | null; body: Record<string, unknown> };
const sent: Sent[] = [];
let answer: () => Response;

beforeEach(() => {
  sent.length = 0;
  vi.spyOn(egress, 'fetch').mockImplementation(async (input, init?: EgressFetchInit) => {
    const request = new Request(input, init);
    sent.push({ url: request.url, method: request.method, bearer: request.headers.get('authorization'), body: JSON.parse(await request.text()) });
    return answer();
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const document = (text: string) => () => Response.json({ status: 'ready', source: 'live-document', live_document: true, item_id: ITEM, text });

describe('readDocumentText', () => {
  it('asks the attachments function as the caller, and as the agent a read works for', async () => {
    answer = document('stored text');
    await expect(readDocumentText('person-token', ITEM, null)).resolves.toBe('stored text');
    await expect(readDocumentText('person-token', ITEM, AGENT)).resolves.toBe('stored text');
    expect(sent.map(({ url, method, bearer }) => ({ url, method, bearer }))).toEqual([
      { url: 'http://supabase.test.local/functions/v1/attachments/file-download', method: 'POST', bearer: 'Bearer person-token' },
      { url: 'http://supabase.test.local/functions/v1/attachments/file-download', method: 'POST', bearer: 'Bearer person-token' },
    ]);
    expect(sent[0]!.body).toEqual({ ref: { item_id: ITEM }, request_id: expect.any(String) });
    expect(sent[1]!.body).toEqual({ ref: { item_id: ITEM }, request_id: expect.any(String), as: AGENT });
  });

  it('keeps a refusal\'s status and code', async () => {
    for (const [status, code] of [[404, 'not_found'], [403, 'denied'], [401, 'unauthorized']] as const) {
      answer = () => Response.json({ error: code, message: 'refused' }, { status });
      const error = await readDocumentText('token', ITEM, null).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ChatFolderReadError);
      expect(error).toMatchObject({ kind: 'attachments', status, message: `${code}: refused` });
    }
  });

  it('a document the function cannot answer (no stored text) fails loudly, never as empty text', async () => {
    vi.useFakeTimers();
    answer = () => Response.json({ error: 'failed', message: 'attachments failed; try again' }, { status: 500 });
    const read = readDocumentText('token', ITEM, null).catch((caught: unknown) => caught);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(await read).toMatchObject({ name: 'ChatFolderReadError', kind: 'attachments', status: 500 });
  });

  it('an answer that is not a text document\'s is not text', async () => {
    answer = () => Response.json({ status: 'ready', source: 'managed-object', item_id: ITEM, url: 'https://cdn.test/object' });
    await expect(readDocumentText('token', ITEM, null)).rejects.toMatchObject({ name: 'ChatFolderReadError', kind: 'not-text' });
  });
});
