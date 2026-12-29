import { describe, expect, it, vi } from 'vitest';

const link = vi.hoisted(() => ({ listeners: new Set<() => void>() }));
vi.mock('@renderer/lib/machine-clients', () => ({
  onMachineReconnected: (_machine: string | null, cb: () => void) => {
    link.listeners.add(cb);
    return () => link.listeners.delete(cb);
  },
}));
type Failure = { sessionId: string; projectId: string; message: string };
const host = vi.hoisted(() => ({
  listeners: new Set<(failure: Failure) => void>(),
  hydrate: vi.fn(async (_project: string, _id: string, _origin: string) => {}),
}));
vi.mock('@renderer/lib/ipc', () => ({
  events: { on: (_channel: unknown, cb: (failure: Failure) => void) => host.listeners.add(cb) },
  rpc: { sessions: { hydrateSession: host.hydrate } },
}));
vi.mock('@renderer/lib/machine-routing', () => ({ machineRegistry: { machineOf: () => null } }));
vi.mock('@renderer/utils/logger', () => ({ log: { warn: vi.fn(), error: vi.fn() } }));
vi.mock('./session-registry', () => ({ sessionRegistry: { get: () => undefined } }));
vi.mock('./session-selectors', () => ({ getSessionPageStore: () => undefined }));
vi.mock('./session-life-views', () => ({ sessionLifeView: () => undefined }));
vi.mock('../gugu-reason', () => ({}));
vi.mock('@renderer/localization/locale-store', () => ({}));
vi.mock('../platform-retry', () => ({ askPlatformAgain: vi.fn() }));

const { sessionStartupFailures } = await import('./session-startup-failures');
const { getSessionPtyManager } = await import('./session-pty-manager');

describe('SessionPtyManager', () => {
  it('listens for its machine coming back only while a tab holds the conversation', () => {
    const manager = getSessionPtyManager('s1');
    expect(link.listeners.size).toBe(0);
    manager.acquire('s1');
    manager.acquire('s1');
    expect(link.listeners.size).toBe(1);
    manager.release('s1');
    expect(link.listeners.size).toBe(1);
    manager.release('s1');
    expect(link.listeners.size).toBe(0);
    manager.acquire('s1');
    expect(link.listeners.size).toBe(1);
  });
});

describe('a terminal that exited while resuming', () => {
  function failed(sessionId: string) {
    host.hydrate.mockClear();
    const manager = getSessionPtyManager(sessionId);
    const report = (message: string) => host.listeners.forEach(cb => cb({ sessionId, projectId: 'p', message }));
    report('old exit');
    return { manager, report, failure: () => sessionStartupFailures.snapshot().find(row => row.sessionId === sessionId) };
  }

  it('starts fresh once and withdraws the old failure without another hydrate', async () => {
    const { manager, failure } = failed('fresh');
    const start = vi.fn(async () => {});
    const pending = manager.recoverTerminal('p', start);
    expect(failure()?.retrying).toBe(true);
    expect(sessionStartupFailures.retry('fresh')).toBe(false);
    await manager.recoverTerminal('p', start);
    await pending;
    expect(start).toHaveBeenCalledOnce();
    expect(host.hydrate).not.toHaveBeenCalled();
    expect(failure()).toBeUndefined();
  });

  it('keeps a newer failure even when the start request succeeds', async () => {
    const { manager, report, failure } = failed('exited');
    await manager.recoverTerminal('p', async () => report('new exit'));
    expect(failure()).toMatchObject({ message: 'new exit', retrying: false });
  });

  it('reports a refused restart and keeps the next retry working', async () => {
    const { manager, failure } = failed('refused');
    await expect(manager.recoverTerminal('p', async () => { throw new Error('refused'); })).rejects.toThrow('refused');
    expect(failure()).toMatchObject({ message: 'refused', retrying: false });
    expect(sessionStartupFailures.retry('refused')).toBe(true);
    await vi.waitFor(() => expect(failure()).toBeUndefined());
    expect(host.hydrate).toHaveBeenCalledExactlyOnceWith('p', 'refused', 'retry');
  });
});
