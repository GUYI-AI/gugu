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

it('ignores an idle adapter exit after success and reports exits with pending work', () => {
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
