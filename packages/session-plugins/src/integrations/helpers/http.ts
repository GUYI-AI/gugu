import { egress } from '@gugu/core/shared/egress';

/** A non-2xx answer from a provider's API. `toIntegrationError` maps it by `status`. */
export class IntegrationHttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
    this.name = 'IntegrationHttpError';
  }
}

export type JsonRequest = {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  /** Appended to the URL; `undefined` values are left out. */
  query?: Record<string, string | number | boolean | undefined>;
  /** Sent as JSON. */
  body?: unknown;
};

/**
 * One JSON request to a provider's HTTP API, through the product's egress (system proxy and certificates), the
 * way every other integration reaches the network. A non-2xx status throws `IntegrationHttpError`.
 */
export async function fetchJson<T>(url: string, request: JsonRequest = {}): Promise<T> {
  const target = new URL(url);
  for (const [key, value] of Object.entries(request.query ?? {})) {
    if (value !== undefined) target.searchParams.set(key, String(value));
  }
  const response = await egress.fetch(target, {
    method: request.method ?? 'GET',
    headers: {
      accept: 'application/json',
      ...(request.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...request.headers,
    },
    ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
  });
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).trim().slice(0, 300);
    throw new IntegrationHttpError(
      response.status,
      `${target.host} answered ${response.status}${detail ? `: ${detail}` : ''}`
    );
  }
  return (await response.json()) as T;
}

/** One GraphQL request: a top-level `errors` answer throws with their messages; otherwise its `data`. */
export async function fetchGraphql<T>(
  url: string,
  headers: Record<string, string>,
  query: string,
  variables?: Record<string, unknown>
): Promise<T> {
  const result = await fetchJson<{ data?: T | null; errors?: Array<{ message?: string }> }>(url, {
    method: 'POST',
    headers,
    body: { query, variables },
  });
  const host = new URL(url).host;
  if (result.errors?.length) {
    throw new Error(result.errors.map((error) => error.message).filter(Boolean).join('; ') || `${host} answered with GraphQL errors`);
  }
  if (!result.data) throw new Error(`${host} answered with no data`);
  return result.data;
}
