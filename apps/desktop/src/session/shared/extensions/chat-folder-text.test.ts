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

/** The function answers after `ms` (Infinity: never), unless the ask is called off first. */
function egressAnswerAfter(ms: number, respond: () => Response): void {
  vi.mocked(egress.fetch).mockImplementation(async (input, init?: EgressFetchInit) => {
    const request = new Request(input, init);
    sent.push({ url: request.url, method: request.method, bearer: request.headers.get('authorization'), body: JSON.parse(await request.text()) });
    return await new Promise<Response>((resolve, reject) => {
      if (Number.isFinite(ms)) setTimeout(() => resolve(respond()), ms);
      const signal = init?.signal;
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });
}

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

  // What the function answers when the document is not there for this reader: HTTP 200 and a status that is not `ready`
  // (gugu-supabase file_transfer_download_as returns the resolver's answer as it is).
  it('a deleted document, one outside the reader\'s chats and a refused message are said as 404 / 403, never as text', async () => {
    for (const [status, http] of [['gone', 404], ['denied', 403], ['missing', 404], ['expired', 404]] as const) {
      answer = () => Response.json({ status });
      const error = await readDocumentText('token', ITEM, null).catch((caught: unknown) => caught);
      expect(error, status).toBeInstanceOf(ChatFolderReadError);
      expect(error, status).toMatchObject({ kind: 'attachments', status: http, message: `file-download answered ${status}` });
    }
  });

  it('an answer no document should get (a device-kept file\'s pending) is a failure without a status', async () => {
    answer = () => Response.json({ status: 'pending', source: 'local', item_id: ITEM });
    const error = await readDocumentText('token', ITEM, null).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ name: 'ChatFolderReadError', kind: 'attachments', message: 'file-download answered pending' });
    expect((error as ChatFolderReadError).status).toBeUndefined();
  });

  it('a slow answer (12 s, the document service is given 35 s) is waited for and read', async () => {
    vi.useFakeTimers();
    egressAnswerAfter(12_000, document('slow text'));
    const read = readDocumentText('token', ITEM, null).catch((caught: unknown) => caught);
    await vi.advanceTimersByTimeAsync(12_500);
    expect(await Promise.race([read, Promise.resolve('still waiting')])).toBe('slow text');
  });

  it('a busy server or a dropped line is said at once, asked once: never retried, never as empty text', async () => {
    vi.useFakeTimers();
    for (const failing of [() => Response.json({ error: 'failed', message: 'attachments failed; try again' }, { status: 500 }),
      () => { throw new TypeError('fetch failed'); }]) {
      sent.length = 0;
      answer = failing;
      const read = readDocumentText('token', ITEM, null).catch((caught: unknown) => caught);
      await vi.advanceTimersByTimeAsync(0);
      expect(await Promise.race([read, Promise.resolve('still waiting')])).toMatchObject({ name: 'ChatFolderReadError', kind: 'attachments' });
      expect(sent).toHaveLength(1);
    }
  });

  it('an ask that never answers is given up after 40 s: the longest a reader waits', async () => {
    vi.useFakeTimers();
    egressAnswerAfter(Infinity, document('never'));
    const read = readDocumentText('token', ITEM, null).catch((caught: unknown) => caught);
    await vi.advanceTimersByTimeAsync(39_900);
    expect(await Promise.race([read, Promise.resolve('still waiting')])).toBe('still waiting');
    await vi.advanceTimersByTimeAsync(200);
    expect(await Promise.race([read, Promise.resolve('still waiting')])).toMatchObject({ name: 'ChatFolderReadError', kind: 'attachments' });
    expect(sent).toHaveLength(1);
  });

  it('an answer that is not a text document\'s is not text', async () => {
    answer = () => Response.json({ status: 'ready', source: 'managed-object', item_id: ITEM, url: 'https://cdn.test/object' });
    await expect(readDocumentText('token', ITEM, null)).rejects.toMatchObject({ name: 'ChatFolderReadError', kind: 'not-text' });
  });
});
