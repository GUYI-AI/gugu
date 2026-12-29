import { describe, expect, it, vi } from 'vitest';
import { SessionHydrationReconciler } from './session-hydration-reconciler';

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function rig() {
  const calls: string[] = [];
  const sessions = {
    hydrateSession: vi.fn(async (id: string) => void calls.push(`hydrate ${id}`)),
    dehydrateSession: vi.fn(async (id: string) => void calls.push(`dehydrate ${id}`)),
  };
  const reconciler = new SessionHydrationReconciler({ sessionId: 's', getSessions: () => sessions, log: { warn: () => {} } });
  return { calls, sessions, reconciler };
}

// This computer's host started again (account-process-host.ts @@@account-process-again). Before: the page kept the leg as
// running, so the terminal stayed blank and everything typed into it was not_found until the window was reloaded.
describe('the host of an open terminal started again', () => {
  it('takes the running leg down and brings it up on the new host', async () => {
    const r = rig();
    r.reconciler.sync(['s']);
    await flush();
    r.reconciler.restart('s');
    await flush();
    expect(r.calls).toEqual(['hydrate s', 'dehydrate s', 'hydrate s']);
  });

  it('brings up a leg that failed on the host before', async () => {
    const r = rig();
    r.sessions.hydrateSession.mockRejectedValueOnce(new Error('unreachable'));
    r.reconciler.sync(['s']);
    await flush();
    r.reconciler.restart('s');
    await flush();
    expect(r.calls).toEqual(['hydrate s']);
    expect(r.reconciler.getFailure('s')).toBeNull();
  });

  it('starts nothing no page shows', async () => {
    const r = rig();
    r.reconciler.restart('s');
    await flush();
    expect(r.calls).toEqual([]);
  });
});
