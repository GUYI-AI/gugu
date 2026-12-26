import { expect, it } from 'vitest';
import type { QueuedPrompt } from '@gugu/session-core/acp';
import { SessionMachine } from './machine';

function prompt(id: string, fields: Partial<QueuedPrompt> = {}): QueuedPrompt {
  return { id, text: id, origin: 'manual', createdAt: 1, updatedAt: 1, ...fields };
}

it('holds a prompt after replay is abandoned until the replacement session is ready', () => {
  const machine = new SessionMachine('session');
  const waiting = prompt('waiting');
  machine.apply({ type: 'ReplayStarted' }, { type: 'PromptQueued', prompt: waiting });
  expect(machine.apply({ type: 'ReplayAbandoned' })).toEqual([{ type: 'state' }]);
  expect(machine.lifecycle).toBe('starting');
  expect(machine.queuedPrompts).toEqual([waiting]);
  expect(machine.apply({ type: 'SessionReady' })).toEqual([
    { type: 'state' },
    { type: 'sendPrompt', sources: [waiting] },
  ]);
});

it('takes nothing out of a held queue, whichever event would drain it', () => {
  const machine = new SessionMachine('session', () => true);
  const waiting = prompt('waiting');
  machine.apply({ type: 'PromptQueued', prompt: waiting });
  const effects = machine.apply(
    { type: 'ReplayStarted' }, { type: 'ReplayEnded', status: 'complete' },
    { type: 'AdmissionReady' }, { type: 'AgentsChanged', runningCount: 0 },
    { type: 'WorkStarted' }, { type: 'WorkEnded', outcome: { kind: 'stopped', stopReason: 'end_turn' } },
  );
  const fresh = new SessionMachine('session', () => true);
  fresh.apply({ type: 'PromptQueued', prompt: waiting });
  expect(fresh.apply({ type: 'SessionReady' })).toEqual([{ type: 'state' }]);
  expect(effects.filter(effect => effect.type === 'sendPrompt' || effect.type === 'warn')).toEqual([]);
  expect(machine.queuedPrompts).toEqual([waiting]);
});

it('steers a busy session but queues steering while cancellation is in flight', () => {
  const machine = new SessionMachine('session');
  const steering = prompt('steering');
  machine.apply({ type: 'SessionReady' }, { type: 'WorkStarted' });
  expect(machine.dispatch({ type: 'Prompt', prompt: steering, steerIfBusy: true })).toEqual({
    success: true, data: [{ type: 'promptSteered', prompt: steering }],
  });
  expect(machine.queuedPrompts).toEqual([]);
  machine.dispatch({ type: 'Cancel' });
  expect(machine.lifecycle).toBe('cancelling');
  expect(machine.dispatch({ type: 'Prompt', prompt: steering, steerIfBusy: true })).toEqual({
    success: true, data: [{ type: 'state' }],
  });
  expect(machine.queuedPrompts).toEqual([steering]);
});

it('reserves the committed text for editing when the client sends an older copy', () => {
  const machine = new SessionMachine('session');
  const waiting = prompt('current', { text: 'committed message' });
  machine.apply({ type: 'PromptQueued', prompt: waiting });
  expect(machine.dispatch({
    type: 'EditQueuedPrompt',
    id: waiting.id,
    input: { text: 'stale echo' },
    updatedAt: 5,
    queueEdit: { draftText: 'stale echo', originalDraftText: 'previous composer draft' },
  })).toEqual({ success: true, data: [{ type: 'state' }] });
  expect(machine.queuedPrompts).toMatchObject([{
    id: waiting.id,
    text: 'committed message',
    updatedAt: 5,
    queueEdit: { draftText: 'committed message', originalDraftText: 'previous composer draft' },
  }]);
  expect(machine.apply({ type: 'SessionReady' })).toEqual([{ type: 'state' }]);
});

it('requeues retained input before its waiting coalesce peer without replacing it', () => {
  const machine = new SessionMachine('session');
  const retained = prompt('retained', { coalesceKey: 'same' });
  const later = prompt('later', { coalesceKey: 'same' });
  machine.apply({ type: 'PromptQueued', prompt: later });
  machine.apply({ type: 'PromptQueued', prompt: retained, retainIdentity: true });
  machine.apply({ type: 'PromptQueued', prompt: prompt('latest', { coalesceKey: 'same' }) });
  expect(machine.queuedPrompts.map(({ id, text, coalesceKey }) => ({ id, text, coalesceKey }))).toEqual([
    { id: 'retained', text: 'retained', coalesceKey: undefined },
    { id: 'later', text: 'latest', coalesceKey: 'same' },
  ]);
});

it('settles both agent scopes before dispatching the next prompt after cancellation', () => {
  const machine = new SessionMachine('session');
  const waiting = prompt('waiting');
  machine.apply(
    { type: 'SessionReady' },
    { type: 'WorkStarted' },
    { type: 'PromptQueued', prompt: waiting },
    { type: 'CancellationRequested' },
  );
  expect(machine.apply({ type: 'WorkEnded', outcome: { kind: 'stopped', stopReason: 'cancelled' } })).toEqual([
    { type: 'state' },
    { type: 'agentEvent', phase: 'stop' },
    { type: 'settleAgents', scope: 'turn', status: 'completed' },
    { type: 'settleAgents', scope: 'all', status: 'failed' },
    { type: 'sendPrompt', sources: [waiting] },
  ]);
  expect(machine.lifecycle).toBe('ready');
  expect(machine.lastStopReason).toBe('cancelled');
  expect(machine.queuedPrompts).toEqual([]);
});

it('keeps a queued prompt across a signal exit and reports the process failure', () => {
  const machine = new SessionMachine('session');
  const waiting = prompt('waiting');
  machine.apply({ type: 'PromptQueued', prompt: waiting });
  expect(machine.apply({ type: 'ProcessClosed', exit: { exitCode: null, signal: 'SIGKILL', stderrTail: '' } })).toEqual([
    { type: 'settleAgents', scope: 'all', status: 'failed' },
    { type: 'state' },
    { type: 'closed', exitCode: null },
  ]);
  expect(machine.lifecycle).toBe('lost');
  expect(machine.sessionState(null).failure).toMatchObject({
    kind: 'adapter-exit',
    exitCode: null,
    signal: 'SIGKILL',
    message: 'ACP adapter exited unexpectedly (signal SIGKILL)',
  });
  expect(machine.queuedPrompts).toEqual([waiting]);
});

it('captures unfinished work before replacing the phase and clearing waits on adapter exit', () => {
  for (const state of ['ready', 'working', 'queued', 'background', 'starting']) {
    const machine = new SessionMachine('session');
    if (state !== 'starting') machine.apply({ type: 'SessionReady' });
    if (state === 'working') machine.apply({ type: 'WorkStarted' });
    if (state === 'queued') machine.apply({ type: 'PromptQueued', prompt: prompt('waiting') });
    if (state === 'background') machine.apply({ type: 'BackgroundCommandsChanged', taskIds: ['command'] });
    machine.apply({ type: 'ProcessClosed', exit: { exitCode: 1, signal: null, stderrTail: '' } });
    expect(machine.sessionState(null).failure, state).toMatchObject({
      kind: 'adapter-exit', exitCode: 1, interruptedWork: state !== 'ready',
    });
  }
});

it('distinguishes a drained permission request from one resolved before disconnect', () => {
  for (const resolved of [true, false]) {
    const machine = new SessionMachine('session');
    machine.apply({ type: 'SessionReady' }, { type: 'PermissionRequested', request: { requestId: 'ask', options: [] } });
    if (resolved) machine.apply({ type: 'PermissionResolved', requestId: 'ask' });
    machine.apply({ type: 'ProcessClosed', exit: { exitCode: 1, signal: null, stderrTail: '' } });
    const state = machine.sessionState(null);
    expect(state.pendingPermissions).toEqual([]);
    expect(state.failure).toMatchObject({ kind: 'adapter-exit', interruptedWork: !resolved });
  }
});
