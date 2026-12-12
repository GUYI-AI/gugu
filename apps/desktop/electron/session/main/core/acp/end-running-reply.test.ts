import { beforeEach, describe, expect, it, vi } from 'vitest';

type Lifecycle = 'ready' | 'working' | 'cancelling';

const runtime = vi.hoisted(() => {
  let lifecycle: Lifecycle = 'ready';
  const listeners = new Set<(state: { lifecycle: Lifecycle }) => void>();
  return {
    deadline: undefined as number | undefined,
    set(next: Lifecycle) {
      lifecycle = next;
      for (const listener of [...listeners]) listener({ lifecycle });
    },
    get: () => lifecycle,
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
      return this.list ? { s1: { sessionId: 's1', lifecycle: runtime.get() } } : { lifecycle: runtime.get(), cancelDeadlineAt: runtime.deadline };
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
      setTimeout(() => { order.push('ended'); runtime.set('ready'); }, 5);
      return { success: true };
    });
    await endRunningReply('s1', cancelTurn).then(() => order.push('restart'));
    expect(cancelTurn).toHaveBeenCalledOnce();
    expect(order).toEqual(['cancel', 'ended', 'restart']);
  });

  it('leaves an idle session alone', async () => {
    const cancelTurn = vi.fn(async () => ({ success: true }));
    await endRunningReply('s1', cancelTurn);
    expect(cancelTurn).not.toHaveBeenCalled();
  });

  it('fails loudly when the reply cannot be stopped', async () => {
    runtime.set('working');
    await expect(endRunningReply('s1', async () => ({ success: false }))).rejects.toThrow(/could not stop its running reply/);
  });
});

it.each(['working', 'cancelling'] as const)('lets restart proceed if a %s turn never reports idle', async state => {
  runtime.set(state);
  const cancel = vi.fn(async () => ({ success: true }));
  vi.useFakeTimers();
  try {
    let issued = false;
    const pending = endRunningReply('s1', cancel).then(() => { issued = true; });
    await vi.advanceTimersByTimeAsync(4999);
    expect(issued).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(issued).toBe(true);
    expect(runtime.listeners.size).toBe(0);
    expect(cancel).toHaveBeenCalledTimes(state === 'working' ? 1 : 0);
    await pending;
  } finally { runtime.set('ready'); vi.useRealTimers(); }
});

it('inherits the first stop deadline on restart and never sends a second cancel', async () => {
  vi.useFakeTimers();
  try {
    runtime.set('cancelling');
    runtime.deadline = Date.now() + 5_000;
    await vi.advanceTimersByTimeAsync(4_900);
    const cancel = vi.fn(async () => ({ success: true }));
    const issued = vi.fn();
    const restart = endRunningReply('s1', cancel).then(issued);
    await vi.advanceTimersByTimeAsync(99);
    expect(issued).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(issued).toHaveBeenCalledOnce();
    expect(cancel).not.toHaveBeenCalled();
    await restart;
  } finally { runtime.deadline = undefined; runtime.set('ready'); vi.useRealTimers(); }
});

it('lets restart proceed even if the cancellation request itself never replies', async () => {
  vi.useFakeTimers();
  try {
    runtime.set('working');
    const issued = vi.fn();
    const restart = endRunningReply('s1', () => new Promise(() => {})).then(issued);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(issued).toHaveBeenCalledOnce();
    expect(runtime.listeners.size).toBe(0);
    await restart;
  } finally { runtime.set('ready'); vi.useRealTimers(); }
});
