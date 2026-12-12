import { egress } from '@gugu/core/shared/egress';
import { expect, vi } from 'vitest';

/** One recorded HTTP exchange: the request an integration must send, and the response it gets back. */
export type RecordedExchange = {
  method?: 'GET' | 'POST';
  /** The full request URL, query included. */
  url: string;
  status?: number;
  response: unknown;
};

export type ReplayedRequest = { method: string; url: string; headers: Headers; body: unknown };

/**
 * Serves `exchanges` in order through `egress.fetch`, the integrations' only way out. A request that does not match
 * the next recorded one (method and full URL) fails the test. Restore with `vi.restoreAllMocks()`.
 */
export function replayFetch(exchanges: RecordedExchange[]) {
  const pending = [...exchanges];
  const requests: ReplayedRequest[] = [];
  vi.spyOn(egress, 'fetch').mockImplementation(async (input, init = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({ method, url, headers: new Headers(init.headers), body });
    const next = pending.shift();
    if (!next) throw new Error(`no recorded response for ${method} ${url}`);
    expect(`${method} ${url}`).toBe(`${next.method ?? 'GET'} ${next.url}`);
    return Response.json(next.response, { status: next.status ?? 200 });
  });
  return {
    requests,
    /** Every recorded exchange was requested. */
    expectAllReplayed: () => expect(pending.map((exchange) => exchange.url)).toEqual([]),
  };
}
