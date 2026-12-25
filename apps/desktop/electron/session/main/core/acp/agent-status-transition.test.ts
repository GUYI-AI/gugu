import type { SessionSummary } from '@gugu/session-core/acp';
import { expect, it } from 'vitest';
import { deriveAcpAgentStatusActions } from './agent-status-transition';

function summary(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    sessionId: 'conversation', projectId: 'project', providerId: 'codex', lifecycle: 'ready',
    isGenerating: false, lastTurnOutcome: 'stopped', lastStopReason: 'end_turn',
    pendingPermissionCount: 0, pendingPermissionWaits: [], backgroundAgentCount: 0,
    backgroundCommandCount: 0, queuedPromptCount: 0, rateLimit: null, title: null, updatedAt: 0,
    ...overrides,
  };
}

it('old host: ignores an idle adapter exit after success and reports exits with pending work', () => {
  const ready = summary();
  const lost = summary({ lifecycle: 'lost', failure: { kind: 'adapter-exit', exitCode: 1, message: 'Provider closed' } });
  expect(deriveAcpAgentStatusActions(ready, lost)).toEqual([]);

  const potentiallyUnfinished = summary({
    ...lost, pendingPermissionCount: 1, pendingPermissionWaits: [{ requestId: 'waiting', waitKind: 'approval' }],
  });
  expect(deriveAcpAgentStatusActions(ready, potentiallyUnfinished)).toMatchObject([
    { kind: 'event', event: { type: 'error', payload: { message: 'Provider closed' } } },
  ]);
});

it('new host: ignores an idle adapter exit after success and reports exits with pending work', () => {
  const ready = summary();
  const lost = summary({
    lifecycle: 'lost',
    failure: { kind: 'adapter-exit', exitCode: 1, message: 'Provider closed', interruptedWork: false },
  });
  expect(deriveAcpAgentStatusActions(ready, lost)).toEqual([]);

  const unfinished = { ...lost, failure: { kind: 'adapter-exit', exitCode: 1, message: 'Provider closed', interruptedWork: true } } as const;
  expect(deriveAcpAgentStatusActions(ready, unfinished)).toMatchObject([
    { kind: 'event', event: { type: 'error', payload: { message: 'Provider closed' } } },
  ]);
});

it('reports a disconnected retry even when the previous turn had already errored', () => {
  const priorError = summary({ lastTurnOutcome: 'errored', lastStopReason: null });
  const lost = summary({
    ...priorError, lifecycle: 'lost',
    failure: { kind: 'adapter-exit', exitCode: 137, message: 'Provider closed', interruptedWork: true },
  });
  expect(deriveAcpAgentStatusActions(priorError, lost)).toMatchObject([
    { kind: 'event', event: { type: 'error', payload: { message: 'Provider closed' } } },
  ]);
});

it('a start failing again on an automatic retry carries the same error: the engine\'s, not where and how long it waited', () => {
  const error = { type: 'spawn_failed' as const, message: 'Auth token revoked' };
  const lostAfter = (waited: string) => summary({ lifecycle: 'lost', queuedPromptCount: 1, failure: { kind: 'start-failed',
    message: `Start failed while opening the engine session, after ${waited}: Auth token revoked`, error } });
  const replaying = summary({ lifecycle: 'replaying', queuedPromptCount: 1 });
  const first = deriveAcpAgentStatusActions(replaying, lostAfter('0.2s in this step, 0.3s since the start began'));
  const retry = deriveAcpAgentStatusActions(replaying, lostAfter('0.1s in this step, 0.4s since the start began'));
  expect(first).toMatchObject([{ kind: 'event', event: { type: 'error', payload: { message: 'Auth token revoked' } } }]);
  expect(retry).toMatchObject([{ kind: 'event', event: { type: 'error', payload: { message: 'Auth token revoked' } } }]);
  // An earlier turn's error does not stand in for the start's: a different start cause is told.
  const afterTurnError = summary({ ...lostAfter('0.1s in this step, 0.2s since the start began'), lastTurnOutcome: 'errored',
    lastStopReason: null, lastTurnError: 'Prompt is too long' });
  expect(deriveAcpAgentStatusActions(replaying, afterTurnError)).toMatchObject([
    { kind: 'event', event: { type: 'error', payload: { message: 'Auth token revoked' } } },
  ]);
});

it('preserves the terminal diagnostic when an errored summary disappears', () => {
  const errored = summary({ lastTurnOutcome: 'errored', lastStopReason: null, lastTurnError: 'Turn failed', modelId: 'model' });
  expect(deriveAcpAgentStatusActions(errored, undefined)).toMatchObject([
    { kind: 'event', event: { type: 'error', sessionId: 'conversation', payload: { message: 'Turn failed', modelId: 'model' } } },
  ]);
});

it('resolves vanished waits, resets a cancelled turn, then republishes surviving background work and waits', () => {
  const held: SessionSummary['pendingPermissionWaits'][number] = { requestId: 'held', waitKind: 'plan' };
  const previous = summary({ lifecycle: 'working', isGenerating: true, backgroundCommandCount: 1,
    pendingPermissionCount: 2, pendingPermissionWaits: [{ requestId: 'gone', waitKind: 'approval' }, held] });
  const next = summary({ lastStopReason: 'cancelled', backgroundCommandCount: 1,
    pendingPermissionCount: 1, pendingPermissionWaits: [held] });

  expect(deriveAcpAgentStatusActions(previous, next)).toMatchObject([
    { kind: 'event', event: { type: 'wait_resolved', payload: { waitId: 'gone' } } },
    { kind: 'reset', sessionId: 'conversation', projectId: 'project' },
    { kind: 'event', event: { type: 'background', payload: { backgroundTasks: 1 } } },
    { kind: 'event', event: { type: 'wait', payload: { waitId: 'held', waitKind: 'plan' } } },
  ]);
});

const exit = { kind: 'adapter-exit', exitCode: 7, message: 'Provider closed', interruptedWork: false } as const;

it.each([
  { lastTurnOutcome: 'none', lastStopReason: null },
  { lastTurnOutcome: 'stopped', lastStopReason: 'cancelled' },
  { lastTurnOutcome: 'stopped', lastStopReason: 'end_turn' },
  { lastTurnOutcome: 'errored', lastStopReason: null },
] as const)('does not turn an idle disconnect into a work event after $lastTurnOutcome/$lastStopReason', (last) => {
  const lost = summary({ lifecycle: 'lost', failure: exit, ...last });
  expect(deriveAcpAgentStatusActions(summary(last), lost)).toEqual([]);
  expect(deriveAcpAgentStatusActions(lost, lost)).toEqual([]);
});

it('honors work interrupted between snapshots, even on a late attachment', () => {
  const lost = summary({ lifecycle: 'lost', failure: { ...exit, interruptedWork: true } });
  for (const previous of [undefined, summary()]) {
    expect(deriveAcpAgentStatusActions(previous, lost)).toMatchObject([{ event: { type: 'error' } }]);
  }
});

it('projects the real turn ending when the intermediate ready state was coalesced with a disconnect', () => {
  const working = summary({ lifecycle: 'working', lastTurnOutcome: 'none', lastStopReason: null });
  const lost = summary({ lifecycle: 'lost', failure: exit });
  expect(deriveAcpAgentStatusActions(working, lost)).toMatchObject([{ event: { type: 'stop' } }]);
  expect(deriveAcpAgentStatusActions(working, { ...lost, lastStopReason: 'cancelled' })).toMatchObject([{ kind: 'reset' }]);
  const failed = { ...lost, lastTurnOutcome: 'errored' as const, lastStopReason: null, lastTurnError: 'Turn failed' };
  for (const previous of [working, undefined]) {
    expect(deriveAcpAgentStatusActions(previous, failed)).toMatchObject([
      { event: { type: 'error', payload: { message: 'Turn failed' } } },
    ]);
  }
});

it('parks a turn that another follows, and goes idle when none does', () => {
  const working = summary({ lifecycle: 'working' });
  const continuing = summary({ continuing: true });
  expect(deriveAcpAgentStatusActions(working, continuing)).toMatchObject([
    { kind: 'event', event: { type: 'stop', payload: { backgroundTasks: 1 } } },
  ]);
  expect(deriveAcpAgentStatusActions(continuing, summary())).toMatchObject([
    { kind: 'event', event: { type: 'background', payload: { backgroundTasks: 0 } } },
  ]);
});
