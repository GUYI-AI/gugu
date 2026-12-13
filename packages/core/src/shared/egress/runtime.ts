import type { EgressBackend } from '../egress'

/** The browser runtime's own network stack, as an egress backend (runtimeEgress in egress.ts wraps it). */
export function runtimeBackend(): EgressBackend {
  return {
    name: 'runtime',
    fetch: (input, init) => globalThis.fetch(input, init),
    webSocket: (url, { protocols }) => new globalThis.WebSocket(url, protocols),
    classify: error => error instanceof TypeError && /fetch failed|failed to fetch|network request failed|networkerror|load failed/i.test(error.message) ? 'connect' : null,
  }
}
