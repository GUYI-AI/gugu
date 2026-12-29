// @vitest-environment jsdom
/**
 * What the page subscribed on another machine belongs to that machine, not to one client of it. A machine the desktop
 * forgot and took back (`remote-hosts-store` forget → `closeMachineClient`, then a new client) answers on the new client;
 * the session-life mirror (`session-life-views`) must hear that machine's pushes and its reconnect there.
 *
 * Before: `onMachineEvent` and `onMachineReconnected` bound to the client of the moment they subscribed, and the mirror
 * subscribes once per machine for the page's life. After the client was replaced no push and no reconnect reached the
 * mirror again: a start's failure never arrived, the session kept its last starting view, and a retry started it on the
 * host with nothing changing on screen.
 *
 * Can it judge false: bind `machineEventOn` / `subscribeMachineLink` to the client again (the old code) and both go red.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LifeView } from '@shared/core/sessions/session-life';

const MACHINE = 'device-client-replaced';

type FakeClient = {
  state: string;
  closed: boolean;
  events: Map<string, Set<(data: unknown) => void>>;
  stateListeners: Set<(state: string) => void>;
  setState(state: string): void;
  emit(channelPart: string, data: unknown): void;
};
const fake = vi.hoisted(() => ({
  /** The host's current views, as its `sessions.lifeView` answers. */
  views: new Map<string, unknown>(),
  clients: [] as FakeClient[],
}));

vi.mock('@shared/remote-hosts', async (importOriginal) => {
  const bridge = {
    lifetime: new AbortController().signal,
    openSessionHost: () => Object.assign(() => new Promise(() => {}), { watchPeerRestart: undefined }),
    listDevices: () => [{ id: MACHINE, label: MACHINE, isOnline: true }],
    subscribeDevices: () => () => {},
  };
  return {
    ...(await importOriginal<typeof import('@shared/remote-hosts')>()),
    remoteHostReachable: () => true,
    findRemoteHostsBridge: () => bridge,
  };
});
vi.mock('@shared/lib/ipc/session-host-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/lib/ipc/session-host-client')>()),
  createSessionHostClient: () => {
    const client: FakeClient = {
      state: 'connecting', closed: false, events: new Map(), stateListeners: new Set(),
      setState(state) { client.state = state; for (const cb of [...client.stateListeners]) cb(state); },
      emit(channelPart, data) {
        if (client.closed) return;
        for (const [channel, set] of client.events) if (channel.includes(channelPart)) for (const cb of [...set]) cb(data);
      },
    };
    fake.clients.push(client);
    return {
      api: {
        invoke: async (channel: string, ...args: unknown[]) => {
          if (client.closed) throw new Error('client closed');
          if (channel.endsWith('lifeView')) return fake.views.get(args[0] as string);
          return undefined;
        },
        eventSend: () => {},
        eventOn: (channel: string, cb: (data: unknown) => void) => {
          const set = client.events.get(channel) ?? client.events.set(channel, new Set()).get(channel)!;
          set.add(cb);
          return () => set.delete(cb);
        },
        getPathForFile: () => '',
        requestWirePort: async () => {},
      },
      state: () => client.state,
      onStateChange: (cb: (state: string) => void) => { client.stateListeners.add(cb); return () => client.stateListeners.delete(cb); },
      hello: () => null,
      connect: async () => {},
      reconnectNow: () => {},
      startOver: () => {},
      close: () => { client.closed = true; client.setState('closed'); },
      openWireTransport: async () => { throw new Error('no wire here'); },
    };
  },
}));
vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: () => {} }));

vi.stubGlobal('electronAPI', { invoke: async () => undefined, eventSend: () => {}, eventOn: () => () => {}, getPathForFile: () => '' });
const { machineRegistry } = await import('@renderer/lib/machine-routing');
const { closeMachineClient, machineClient, onEachMachine } = await import('@renderer/lib/machine-clients');
const { onMachineEvent } = await import('@renderer/lib/ipc');
const { lifeReadable, readLifeVia, sessionLifeView } = await import('./session-life-views');
const { hostTimeline } = await import('@/components/session-watch/host-timeline');
const { bindUnregisteredSessionLookup } = await import('./unregistered-session-lookup');

function view(sessionId: string, version: number, kind: LifeView['kind']): LifeView {
  return { sessionId, version, kind, pending: { count: 0, items: [] }, hold: null, failure: null } as unknown as LifeView;
}
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0)); };

/** The desktop forgets the machine and takes it back: the old client closes, a new one opens. */
function replaceClient(): FakeClient {
  closeMachineClient(MACHINE);
  machineClient(MACHINE);
  const client = fake.clients.at(-1)!;
  client.setState('open');
  return client;
}

describe('a machine client replaced under the session-life mirror', () => {
  it('reads the view again on the new client instead of keeping the closed one', async () => {
    const id = '0e5a7c1d-0000-4000-8000-000000000001';
    machineRegistry.propose(MACHINE, [id]);
    machineClient(MACHINE);
    fake.clients.at(-1)!.setState('open');
    fake.views.set(id, view(id, 7, 'starting'));
    sessionLifeView(id);
    await flush();
    expect(sessionLifeView(id)?.kind).toBe('starting');
    // The host failed that start and restarted meanwhile (its versions count from 1 again).
    fake.views.set(id, view(id, 1, 'failed'));
    replaceClient();
    sessionLifeView(id);
    await flush();
    expect(sessionLifeView(id)?.kind).toBe('failed');
  });

  it('takes the pushes of the new client', async () => {
    const id = '0e5a7c1d-0000-4000-8000-000000000002';
    machineRegistry.propose(MACHINE, [id]);
    fake.views.set(id, view(id, 1, 'dormant'));
    sessionLifeView(id);
    await flush();
    expect(sessionLifeView(id)?.kind).toBe('dormant');
    const client = replaceClient();
    sessionLifeView(id);
    await flush();
    fake.views.set(id, view(id, 3, 'failed'));
    client.emit('life-view', view(id, 3, 'failed'));
    expect(sessionLifeView(id)?.kind).toBe('failed');
  });
});

// With accounts in their own processes this computer's host is one, and it is started again after a crash
// (account-process-host.ts @@@account-process-again). Before: its views were kept, so a session that had started once
// drew "opening session" for good: every version of the new process was below the kept one.
describe('this computer\'s own host started again under the session-life mirror', () => {
  let state = 'open';
  const listeners = new Set<(next: string) => void>();
  const link = (next: string) => { state = next; for (const cb of [...listeners]) cb(next); };
  beforeEach(() => {
    vi.stubGlobal('__GUGU_TASK_HOST_BRIDGE__', {
      invoke: async (channel: string, ...args: unknown[]) => channel.endsWith('lifeView') ? fake.views.get(args[0] as string) : undefined,
      eventSend: () => {}, eventOn: () => () => {}, getPathForFile: () => '', requestWirePort: async () => {},
      connection: { state: () => state, onStateChange: (cb: (next: string) => void) => { listeners.add(cb); return () => listeners.delete(cb); } },
    });
  });

  it('takes the views of the new process, whose versions count from 1 again', async () => {
    const id = '0e5a7c1d-0000-4000-8000-000000000003';
    fake.views.set(id, view(id, 7, 'starting'));
    sessionLifeView(id);
    await flush();
    expect(sessionLifeView(id)?.kind).toBe('starting');
    link('closed');
    fake.views.set(id, view(id, 1, 'dormant'));
    link('connecting'); link('open');
    sessionLifeView(id);
    await flush();
    expect(sessionLifeView(id)?.kind).toBe('dormant');
  });

  it('tells the session timelines it follows, which subscribe again: the new process knows no subscription', () => {
    const heard: boolean[] = [];
    const stop = hostTimeline(null).onLinkChange('', (open) => heard.push(open));
    link('closed'); link('connecting'); link('open');
    expect(heard).toEqual([false, true]);
    stop();
    link('closed'); link('open');
    expect(heard).toEqual([false, true]);
  });
});

describe('a per-machine setup (onEachMachine) across a replaced client', () => {
  it('runs once per machine: each push arrives once on the new client, and none after teardown', async () => {
    machineClient(MACHINE);
    fake.clients.at(-1)!.setState('open');
    let heard = 0;
    const stop = onEachMachine((deviceId) => onMachineEvent(deviceId, { name: 'probe.notified' } as never, () => { heard++; }));
    fake.clients.at(-1)!.emit('probe.notified', {});
    expect(heard).toBe(1);
    const client = replaceClient();
    client.emit('probe.notified', {});
    expect(heard, 'one push on the new client').toBe(2);
    stop();
    client.emit('probe.notified', {});
    expect(heard, 'after teardown').toBe(2);
  });
});

describe('a session this page is still creating', () => {
  it('is not read before its host has the row, and is read once it has', async () => {
    const id = '0e5a7c1d-0000-4000-8000-000000000004';
    let unregistered = true;
    bindUnregisteredSessionLookup((sessionId) => sessionId === id && unregistered);
    machineRegistry.propose(MACHINE, [id]);
    machineClient(MACHINE);
    fake.clients.at(-1)!.setState('open');
    fake.views.set(id, view(id, 1, 'starting'));
    sessionLifeView(id);
    await flush();
    expect(sessionLifeView(id)).toBeNull();
    unregistered = false;
    sessionLifeView(id);
    await flush();
    expect(sessionLifeView(id)?.kind).toBe('starting');
  });
});

describe('a host without the view read (a phone that has not updated)', () => {
  const refusing = (key: string, code: string) => ({ key, listen: () => () => {},
    read: async (): Promise<LifeView> => { throw Object.assign(new Error('The phone host does not support sessions.lifeView yet'), { code }); } });

  it('has no view and says no failure; any other refusal is still said', async () => {
    for (const [key, code, said] of [['old-phone', 'unknown_method', null], ['refusing-phone', 'forbidden', 'The phone host does not support sessions.lifeView yet']] as const) {
      const route = refusing(key, code);
      await expect(readLifeVia(route, 'task')).rejects.toThrow();
      expect(lifeReadable(route, 'task').get()).toEqual({ view: null, error: said });
    }
  });
});
