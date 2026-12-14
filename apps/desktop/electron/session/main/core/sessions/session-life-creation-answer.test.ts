import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const life = vi.hoisted(() => ({ resolve: (_: string) => {}, cancel: vi.fn() }));
vi.mock('./session-life', () => ({
  sessionLife: () => ({
    awaitStartIdentity: () => ({ outcome: new Promise((resolve) => { life.resolve = resolve; }), cancel: life.cancel }),
  }),
}));
vi.mock('@main/lib/logger', () => ({ log: { info: () => {} } }));
vi.mock('@main/db/client', () => ({ db: {} }));

import { bindAtCreation } from './session-life-creation';

beforeEach(() => { vi.useFakeTimers(); life.cancel.mockClear(); });
afterEach(() => { vi.useRealTimers(); });

it('counts the deadline from the answer: a start bound while the workspace was still awaited answers bound', async () => {
  const answer = bindAtCreation('s');
  await vi.advanceTimersByTimeAsync(20_000);
  life.resolve('bound');
  await expect(answer(true)).resolves.toBeNull();
  expect(life.cancel).not.toHaveBeenCalled();
});

it('answers a start still binding 15 s after the answer was asked as not bound, and unregisters its wait', async () => {
  const answer = bindAtCreation('s');
  const answered = answer(true);
  await vi.advanceTimersByTimeAsync(15_000);
  await expect(answered).resolves.toBe('Session s: its start is still binding its identity after 15 s');
  expect(life.cancel).toHaveBeenCalledOnce();
});

it('unregisters the wait of a creation that owes no answer (refused, or its workspace failed)', async () => {
  await expect(bindAtCreation('s')(false)).resolves.toBeNull();
  expect(life.cancel).toHaveBeenCalledOnce();
});
