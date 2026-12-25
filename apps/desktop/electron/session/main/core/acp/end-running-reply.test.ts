import type { SessionState } from '@gugu/session-core/acp';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionMachine } from '../../../../../../../packages/session-runtime/src/acp-agents/machine/machine';

const runtime = vi.hoisted(() => ({ machine: null as unknown as SessionMachine, listeners: new Set<(state: SessionState) => void>() }));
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
    ready = Promise.resolve();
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
