import { afterEach, describe, expect, it } from 'vitest';
import { agentHookService } from '@main/core/agent-hooks/agent-hook-service';
import { LocalSessionAdmission } from './local-session-admission';

const start = (sourceId: string, origin?: 'subagent') => agentHookService.emitAgentEvent({
  type: 'start', sourceId, projectId: 'p', sessionId: 's', timestamp: Date.now(), payload: origin ? { origin } : {},
});
const settled = () => new Promise(resolve => setTimeout(resolve, 0));

describe('LocalSessionAdmission.hasTakenInput', () => {
  let admission: LocalSessionAdmission | undefined;
  afterEach(() => admission?.dispose());

  it('holds once this spawn reports a turn start, even when its status reading never changed', async () => {
    admission = new LocalSessionAdmission('s', 'spawn-1');
    expect(admission.hasTakenInput()).toBe(false);
    start('spawn-1');
    await settled();
    expect(admission.hasTakenInput()).toBe(true);
  });

  it('awaits the first turn it was given until its own start, and never when it was given none', async () => {
    admission = new LocalSessionAdmission('s', 'spawn-1', undefined, true);
    expect(admission.awaitsFirstTurn()).toBe(true);
    start('spawn-0');
    await settled();
    expect(admission.awaitsFirstTurn()).toBe(true);
    start('spawn-1');
    await settled();
    expect(admission.awaitsFirstTurn()).toBe(false);
    admission.dispose();
    admission = new LocalSessionAdmission('s', 'spawn-2');
    expect(admission.awaitsFirstTurn()).toBe(false);
  });

  it('wakes whoever waits for that start when it lands later', async () => {
    admission = new LocalSessionAdmission('s', 'spawn-1');
    let woke = false;
    void admission.whenInputTaken().then(() => { woke = true; });
    await settled();
    expect(woke).toBe(false);
    start('spawn-1');
    await settled();
    expect(woke).toBe(true);
  });

  it('ignores another spawn and a subagent of this one', async () => {
    admission = new LocalSessionAdmission('s', 'spawn-1');
    start('spawn-0');
    start('spawn-1', 'subagent');
    await settled();
    expect(admission.hasTakenInput()).toBe(false);
  });
});
