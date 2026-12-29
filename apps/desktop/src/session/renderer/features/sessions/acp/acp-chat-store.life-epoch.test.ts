// @vitest-environment jsdom
/**
 * A start on another machine waits for that host's session-life to answer (`_startThroughLife`). The page mirrors the
 * host's views (`session-life-views`), and that mirror counts versions per link epoch: a link that comes back drops the
 * machine's views, and a restarted host counts from 1 again.
 *
 * Before: the wait read `sessionLifeView(id)!.version` and compared it with the version read before the start. A link
 * that came back while it waited dropped the view, so the wait threw `Cannot read properties of null (reading
 * 'version')` and the page said that as the start's failure; a retry after a host restart compared the new host's
 * versions with the old host's, so the new host's answer never counted (the page kept starting) and its failure was
 * never shown.
 *
 * Can it judge false: put the old wait back and the first case rejects with that TypeError; put `_lifeRetriedVersion`
 * back and the second case shows no failure; let the wait drop a failed read and the read-failure case never settles.
 */
import { describe, expect, it, vi } from 'vitest';
import type { LifeView } from '@shared/core/sessions/session-life';
import { installAcpChatStoreHost } from './acp-chat-store.test-host';

const MACHINE = 'device-life-epoch';

const host = vi.hoisted(() => ({
  /** The host's current view of each session, as its `lifeView` answers. */
  views: new Map<string, LifeView>(),
  starts: [] as string[],
  /** Set: the host's `lifeView` fails with it. */
  readError: null as string | null,
  /** Set: the next `lifeView` answers with it instead. */
  nextRead: null as Promise<LifeView> | null,
  onStart: () => {},
  push: (_view: LifeView) => {},
  reconnect: () => {},
}));

vi.mock('@renderer/lib/ipc', async (importOriginal) => {
  const ipc = await importOriginal<typeof import('@renderer/lib/ipc')>();
  const pushes = new Set<(view: LifeView) => void>();
  host.push = (view) => { host.views.set(view.sessionId, view); for (const push of [...pushes]) push(view); };
  return {
    ...ipc,
    rpcOn: (machine: string | null | undefined) => machine !== MACHINE ? ipc.rpcOn(machine) : {
      sessions: {
        lifeView: async (sessionId: string) => {
          const held = host.nextRead;
          host.nextRead = null;
          if (held) return held;
          if (host.readError) throw new Error(host.readError);
          return host.views.get(sessionId)!;
        },
        lifeStart: async (sessionId: string) => { host.starts.push(sessionId); host.onStart(); },
      },
    },
    onMachineEvent: (machine: string | null, event: { name: string }, cb: (data: unknown) => void) => {
      if (machine !== MACHINE) return ipc.onMachineEvent(machine, event, cb);
      pushes.add(cb);
      return () => pushes.delete(cb);
    },
  };
});
vi.mock('@renderer/lib/machine-clients', async (importOriginal) => {
  const clients = await importOriginal<typeof import('@renderer/lib/machine-clients')>();
  const reconnected = new Set<() => void>();
  host.reconnect = () => { for (const listener of [...reconnected]) listener(); };
  return {
    ...clients,
    machineClient: (deviceId: string) => deviceId === MACHINE ? {} : clients.machineClient(deviceId),
    onMachineReconnected: (deviceId: string, listener: () => void) => {
      if (deviceId !== MACHINE) return clients.onMachineReconnected(deviceId, listener);
      reconnected.add(listener);
      return () => reconnected.delete(listener);
    },
  };
});

installAcpChatStoreHost();
const { AcpChatStore } = await import('./acp-chat-store');
await import('@renderer/lib/stores/app-state');
const { machineRegistry } = await import('@renderer/lib/machine-routing');

function view(sessionId: string, version: number, kind: LifeView['kind'], message?: string): LifeView {
  return {
    sessionId, version, kind, stage: kind === 'starting' ? { at: 'cli' } : null, resumes: true,
    pending: { count: 0, items: [] }, hold: kind === 'failed' ? 'start-failed' : null,
    failure: kind === 'failed' ? { at: 'channel', step: null, message: message!, cause: { name: 'Error', message: message! } } : null,
    lastExit: null, processExited: false, nativeSession: null,
  } as unknown as LifeView;
}

let n = 0;
function makeStore() {
  n += 1;
  const sessionId = `6f1e0c2a-0000-4000-8000-${String(n).padStart(12, '0')}`;
  machineRegistry.propose(MACHINE, [sessionId]);
  const store = new AcpChatStore(sessionId, 'proj-life-epoch');
  // The start wait is private; this is its contract.
  const start = (retry: boolean) => (store as unknown as { _startThroughLife(retry: boolean): Promise<boolean> })._startThroughLife(retry);
  return { store, sessionId, start };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('a start on another machine across a link that comes back', () => {
  it('settles on the host answer read after the link came back, not on a dropped view', async () => {
    const { sessionId, start } = makeStore();
    host.views.set(sessionId, view(sessionId, 5, 'failed', 'earlier failure'));
    const started = start(true);
    await flush();
    expect(host.starts).toContain(sessionId);
    host.push(view(sessionId, 6, 'starting'));
    // The host restarted meanwhile (its versions count from 1 again), and the link came back.
    host.views.set(sessionId, view(sessionId, 1, 'failed', 'Resource not found'));
    host.reconnect();
    await expect(started).resolves.toBe(false);
  });

  it('shows the restarted host failure after a retry, though its version is below the one retried', async () => {
    const { store, sessionId, start } = makeStore();
    host.views.set(sessionId, view(sessionId, 9, 'failed', 'earlier failure'));
    const started = start(true);
    await flush();
    host.views.set(sessionId, view(sessionId, 2, 'failed', 'Resource not found'));
    host.reconnect();
    await expect(started).resolves.toBe(false);
    expect(store.loadError?.message).toContain('Resource not found');
  });

  it('ends with the read failure when the host cannot be read after the link came back', async () => {
    const { sessionId, start } = makeStore();
    host.views.set(sessionId, view(sessionId, 4, 'failed', 'earlier failure'));
    const started = start(true);
    await flush();
    host.push(view(sessionId, 5, 'starting'));
    host.readError = 'host unreachable';
    try {
      host.reconnect();
      await expect(started).rejects.toThrow('host unreachable');
    } finally {
      host.readError = null;
    }
  });

  it('is not ended by a read of the previous link that fails late', async () => {
    const { sessionId, start } = makeStore();
    host.views.set(sessionId, view(sessionId, 4, 'failed', 'earlier failure'));
    let failOldRead = (_error: Error) => {};
    // The link comes back while the start is being acknowledged, so the wait has to read; that read stays in flight.
    host.onStart = () => {
      host.onStart = () => {};
      host.reconnect();
      host.nextRead = new Promise<LifeView>((_resolve, reject) => { failOldRead = reject; });
    };
    let outcome: unknown = 'waiting';
    const started = start(true).then((ready) => { outcome = ready; }, (error: Error) => { outcome = error.message; });
    await flush();
    host.views.set(sessionId, view(sessionId, 1, 'starting'));
    host.reconnect();
    await flush();
    failOldRead(new Error('old link closed'));
    await flush();
    expect(outcome).toBe('waiting');
    host.push(view(sessionId, 2, 'ready'));
    await started;
    expect(outcome).toBe(true);
  });

  it('within one link, a view no newer than the one read before the start does not answer it', async () => {
    const { sessionId, start } = makeStore();
    host.views.set(sessionId, view(sessionId, 3, 'failed', 'earlier failure'));
    let settled = false;
    const started = start(true).then((ready) => { settled = true; return ready; });
    await flush();
    host.push(view(sessionId, 3, 'failed', 'earlier failure'));
    await flush();
    expect(settled).toBe(false);
    host.push(view(sessionId, 4, 'starting'));
    host.push(view(sessionId, 5, 'ready'));
    await expect(started).resolves.toBe(true);
  });
});
