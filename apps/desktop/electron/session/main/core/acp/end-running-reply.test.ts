import { beforeEach, describe, expect, it, vi } from 'vitest';

type Lifecycle = 'ready' | 'working' | 'cancelling';

const runtime = vi.hoisted(() => {
  let lifecycle: Lifecycle = 'ready';
  let lastTurnOutcome: 'none' | 'stopped' = 'none';
  const listeners = new Set<(state: { lifecycle: Lifecycle }) => void>();
  return {
    set(next: Lifecycle, outcome: 'none' | 'stopped' = 'none') {
      lifecycle = next;
      lastTurnOutcome = outcome;
      for (const listener of [...listeners]) listener({ lifecycle });
    },
    get: () => lifecycle,
    outcome: () => lastTurnOutcome,
    listeners,
  };
});

vi.mock('./controller', () => ({
  initializeAcpRuntimeProcess: async () => ({
    client: { sessions: { state: () => ({ list: true }) }, session: { state: () => ({ list: false }) } },
  }),
}));

vi.mock('@gugu/session-wire', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@gugu/session-wire')>()),
  ReplicaState: class {
    ready = Promise.resolve();
    current() {
      return this.list ? { s1: { sessionId: 's1', lifecycle: runtime.get() } } : { lifecycle: runtime.get(), lastTurnOutcome: runtime.outcome() };
    }
    onChange(listener: (state: { lifecycle: Lifecycle }) => void) {
      runtime.listeners.add(listener);
      return () => runtime.listeners.delete(listener);
    }
    dispose() {}
    private list: boolean;
    constructor(source: { list: boolean }) {
      this.list = source.list;
    }
  },
}));

import { endRunningReply } from './session-summary-reader';

describe('a restart of a replying session', () => {
  beforeEach(() => {
    runtime.listeners.clear();
    runtime.set('ready');
  });

  it('cancels the reply and returns only once the turn has ended', async () => {
    runtime.set('working');
    const order: string[] = [];
    const cancelTurn = vi.fn(async () => {
      order.push('cancel');
      queueMicrotask(() => runtime.set('cancelling'));
      setTimeout(() => { order.push('ended'); runtime.set('ready', 'stopped'); }, 5);
      return { success: true };
    });
    await expect(endRunningReply('s1', cancelTurn).finally(() => order.push('restart'))).resolves.toBe(true);
    expect(cancelTurn).toHaveBeenCalledOnce();
    expect(order).toEqual(['cancel', 'ended', 'restart']);
  });

  it('says a reply that finished before the stop reached it was not cut short', async () => {
    runtime.set('working');
    await expect(endRunningReply('s1', async () => { runtime.set('ready'); return { success: true }; })).resolves.toBe(false);
  });

  it('leaves an idle session alone', async () => {
    const cancelTurn = vi.fn(async () => ({ success: true }));
    await expect(endRunningReply('s1', cancelTurn)).resolves.toBe(false);
    expect(cancelTurn).not.toHaveBeenCalled();
  });

  it('fails loudly when the reply cannot be stopped', async () => {
    runtime.set('working');
    await expect(endRunningReply('s1', async () => ({ success: false }))).rejects.toThrow(/could not stop its running reply/);
  });
});
