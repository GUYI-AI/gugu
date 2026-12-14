import { describe, expect, it } from 'vitest';
import { DownloadSiteMarketBackend } from './download-site';

// index.json is asked with the ETag of the index in hand: the site's 304 is "the same", any 200 the new text and its ETag.
describe('DownloadSiteMarketBackend.readIndex', () => {
  const site = (answer: () => Response) => {
    const asked: { url: string; ifNoneMatch: string | null }[] = [];
    const fetchFile = (async (url: string, init?: RequestInit) => {
      asked.push({ url, ifNoneMatch: new Headers(init?.headers).get('if-none-match') });
      return answer();
    }) as typeof globalThis.fetch;
    return { asked, backend: new DownloadSiteMarketBackend('https://download.example/market/', 5_000, fetchFile) };
  };

  it('without an ETag asks plainly and hands back the text with the site ETag', async () => {
    const { asked, backend } = site(() => new Response('{"apps":[]}', { headers: { etag: '"v1"' } }));
    expect(await backend.readIndex(null)).toEqual({ text: '{"apps":[]}', etag: '"v1"' });
    expect(asked).toEqual([{ url: 'https://download.example/market/index.json', ifNoneMatch: null }]);
  });

  it('with an ETag asks If-None-Match; 304 is null, a changed index is its new text', async () => {
    let answer = () => new Response(null, { status: 304 });
    const { asked, backend } = site(() => answer());
    expect(await backend.readIndex('"v1"')).toBeNull();
    answer = () => new Response('{"apps":[1]}', { headers: { etag: '"v2"' } });
    expect(await backend.readIndex('"v1"')).toEqual({ text: '{"apps":[1]}', etag: '"v2"' });
    expect(asked.map((entry) => entry.ifNoneMatch)).toEqual(['"v1"', '"v1"']);
  });

  it('a 304 to a plain read is no answer: it throws', async () => {
    const { backend } = site(() => new Response(null, { status: 304 }));
    await expect(backend.readText('meta/one/1.0.0.json')).rejects.toThrow('HTTP 304');
  });
});
