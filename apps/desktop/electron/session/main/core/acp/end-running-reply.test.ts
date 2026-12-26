import type { SessionState } from '@gugu/session-core/acp';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionMachine } from '../../../../../../../packages/session-runtime/src/acp-agents/machine/machine';

const runtime = vi.hoisted(() => ({ ready: Promise.resolve() as Promise<void>, machine: null as unknown as SessionMachine, listeners: new Set<(state: SessionState) => void>() }));
const state = () => runtime.machine.sessionState(null);
function apply(...events: Parameters<SessionMachine['apply']>): void {
  runtime.machine.apply(...events);
  for (const listener of [...runtime.listeners]) listener(state());
}
const ended = (outcome: Extract<Parameters<SessionMachine['apply']>[0], { type: 'WorkEnded' }>['outcome']) => apply({ type: 'WorkEnded', outcome });

vi.mock('./controller', () => ({
  initializeAcpRuntimeProcess: async () => ({
    client: { sessions: { state: () => ({ list: true }) }, session: { state: () => ({ list: false }) } },
  }),
}));

vi.mock('@gugu/session-wire', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@gugu/session-wire')>()),
  ReplicaState: class {
    get ready() { return this.list ? Promise.resolve() : runtime.ready; }
    current() {
      return this.list ? { s1: { sessionId: 's1', lifecycle: state().lifecycle } } : state();
    }
    onChange(listener: (state: SessionState) => void) {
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
    runtime.ready = Promise.resolve();
    runtime.machine = new SessionMachine('s1');
    apply({ type: 'SessionReady' });
  });

  it('cancels the reply and returns only once the turn has ended', async () => {
    apply({ type: 'WorkStarted' });
    const order: string[] = [];
    const cancelTurn = vi.fn(async () => {
      order.push('cancel');
      queueMicrotask(() => apply({ type: 'CancellationRequested' }));
      setTimeout(() => { order.push('ended'); ended({ kind: 'stopped', stopReason: 'cancelled' }); }, 5);
      return { success: true };
    });
    await expect(endRunningReply('s1', cancelTurn).finally(() => order.push('restart'))).resolves.toBe(true);
    expect(cancelTurn).toHaveBeenCalledOnce();
    expect(order).toEqual(['cancel', 'ended', 'restart']);
  });

  it.each([
    ['finished by itself', { kind: 'stopped', stopReason: 'end_turn' }, false],
    ['ran into its token limit', { kind: 'stopped', stopReason: 'max_tokens' }, false],
    ['was cancelled', { kind: 'stopped', stopReason: 'cancelled' }, true],
    ['failed', { kind: 'errored' }, true],
  ] as const)('a reply that %s as the stop arrived says so', async (_how, outcome, cut) => {
    apply({ type: 'WorkStarted' });
    await expect(endRunningReply('s1', async () => { ended(outcome); return { success: true }; })).resolves.toBe(cut);
  });

  it.each([
    ['finished by itself', 'end_turn', false],
    ['was cancelled', 'cancelled', true],
  ] as const)('a reply that %s is told apart from the queued message that starts right after it', async (_how, stopReason, cut) => {
    apply({ type: 'WorkStarted' });
    apply({ type: 'PromptQueued', prompt: { id: 'q1', text: 'next', origin: 'manual', createdAt: 1, updatedAt: 1 } });
    await expect(endRunningReply('s1', async () => {
      ended({ kind: 'stopped', stopReason });
      apply({ type: 'WorkStarted' });
      return { success: true };
    })).resolves.toBe(cut);
    expect(state()).toMatchObject({ lifecycle: 'working', lastTurnOutcome: 'none', queuedPrompts: [] });
  });

  it.each([
    ['never ends its turn', false, async () => ({ success: true })],
    ['never answers the cancel', false, () => new Promise<never>(() => {})],
    ['never says how it is', true, async () => ({ success: true })],
  ] as const)('an engine that %s is restarted after 10 s, as a cut reply', async (_how, silent, answer) => {
    vi.useFakeTimers();
    try {
      apply({ type: 'WorkStarted' });
      let speak!: () => void;
      if (silent) runtime.ready = new Promise<void>((resolve) => { speak = resolve; });
      const cancelTurn = vi.fn(answer);
      const settled = vi.fn();
      void endRunningReply('s1', cancelTurn).then(settled);
      await vi.advanceTimersByTimeAsync(9_000);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(settled).toHaveBeenCalledExactlyOnceWith(true);
      // Heard only now, when another engine may already be replying: that reply is not cancelled.
      if (silent) { speak(); await vi.advanceTimersByTimeAsync(0); expect(cancelTurn).not.toHaveBeenCalled(); }
    } finally { vi.useRealTimers(); }
  });

  it('leaves an idle session alone, whatever its last reply ended with', async () => {
    apply({ type: 'WorkStarted' });
    ended({ kind: 'stopped', stopReason: 'cancelled' });
    const cancelTurn = vi.fn(async () => ({ success: true }));
    await expect(endRunningReply('s1', cancelTurn)).resolves.toBe(false);
    expect(cancelTurn).not.toHaveBeenCalled();
  });

  it('fails loudly when the reply cannot be stopped', async () => {
    apply({ type: 'WorkStarted' });
    await expect(endRunningReply('s1', async () => ({ success: false }))).rejects.toThrow(/could not stop its running reply/);
  });
});
