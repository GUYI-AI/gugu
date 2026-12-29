import { describe, expect, it, vi } from 'vitest';

const link = vi.hoisted(() => ({ listeners: new Set<() => void>() }));
vi.mock('@renderer/lib/machine-clients', () => ({
  onMachineReconnected: (_machine: string | null, cb: () => void) => {
    link.listeners.add(cb);
    return () => link.listeners.delete(cb);
  },
}));
vi.mock('@renderer/lib/ipc', () => ({ events: { on: () => () => undefined }, rpc: {} }));
vi.mock('@renderer/lib/machine-routing', () => ({ machineRegistry: { machineOf: () => null } }));
vi.mock('@renderer/utils/logger', () => ({ log: { warn: vi.fn(), error: vi.fn() } }));
vi.mock('./session-registry', () => ({ sessionRegistry: { get: () => undefined } }));
vi.mock('./session-selectors', () => ({ getSessionPageStore: () => undefined }));
vi.mock('./session-life-views', () => ({ sessionLifeView: () => undefined }));
vi.mock('./session-startup-failures', () => ({ sessionStartupFailures: { clear: vi.fn() } }));
vi.mock('../platform-retry', () => ({ askPlatformAgain: vi.fn() }));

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
