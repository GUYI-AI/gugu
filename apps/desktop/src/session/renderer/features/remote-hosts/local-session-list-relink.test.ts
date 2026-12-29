// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { SESSION_HOST_BRIDGE_KEY } from '@renderer/lib/electron-api';
import { startSessionListSync } from '@renderer/lib/remote-sessions/session-list-sync';
import { machineSessionListClient } from './machine-session-list';

// An account's process started again knows nothing this window subscribed (electron-api.ts onLocalHostLinkChange).
it('subscribes to this computer’s session list again once the link to its host is back', async () => {
  const listeners = new Set<(state: string) => void>();
  let state = 'open';
  const invoke = vi.fn(async (_channel: string) => ({ ok: true, value: null }));
  Object.assign(window, {
    [SESSION_HOST_BRIDGE_KEY]: {
      invoke,
      eventOn: () => () => undefined,
      connection: {
        state: () => state,
        onStateChange: (cb: (next: string) => void) => {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
      },
    },
  });
  const subscribes = () => invoke.mock.calls.filter(([channel]) => channel.endsWith('sessionsSubscribe')).length;
  const sync = startSessionListSync(machineSessionListClient, 'local', { onList: () => undefined });
  await vi.waitFor(() => expect(subscribes()).toBe(1));
  for (const next of ['closed', 'connecting', 'open']) {
    state = next;
    for (const cb of listeners) cb(next);
  }
  await vi.waitFor(() => expect(subscribes()).toBe(2));
  sync.stop();
});
