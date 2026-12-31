import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const life = vi.hoisted(() => ({ resolve: (_: string) => {}, reject: (_: Error) => {}, cancel: vi.fn(), startIfNeverHeld: vi.fn() }));
vi.mock('./session-life', () => ({
  sessionLife: () => ({
    awaitStartIdentity: () => ({ outcome: new Promise((resolve, reject) => { life.resolve = resolve; life.reject = reject; }), cancel: life.cancel }),
    startIfNeverHeld: life.startIfNeverHeld,
  }),
}));
vi.mock('@main/lib/logger', () => ({ log: { info: () => {} } }));
vi.mock('@main/db/client', () => ({ db: {} }));

import { bindAtCreation, startToBind } from './session-life-creation';

beforeEach(() => { vi.useFakeTimers(); life.cancel.mockClear(); life.startIfNeverHeld.mockClear(); });
afterEach(() => { vi.useRealTimers(); });

it('keeps the identity refusal sentence intact for the creation result', async () => {
  const message = '智能体已到上限（137/137）。归档不用的就能再建。';
  const answer = bindAtCreation('s');
  life.reject(new Error(message));
  await expect(answer(true)).resolves.toBe(message);
});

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

it('starts a session no start has bound and answers once that start bound it', async () => {
  const bound = startToBind('s');
  expect(life.startIfNeverHeld).toHaveBeenCalledExactlyOnceWith('s');
  life.resolve('bound');
  await expect(bound).resolves.toBeUndefined();
});

it('fails with the reason its start bound no identity', async () => {
  const bound = startToBind('s');
  const failed = expect(bound).rejects.toThrow('its start is still binding its identity after 15 s');
  await vi.advanceTimersByTimeAsync(15_000);
  await failed;
});

it('fails a read whose start ended before binding (Stop, sign-out, delete): it never reads a later start', async () => {
  const bound = startToBind('s');
  life.resolve('ended');
  await expect(bound).rejects.toThrow('Session s: its start ended before binding an identity');
});

it('unregisters its wait and keeps the reason when the start is refused at once', async () => {
  life.startIfNeverHeld.mockImplementationOnce(() => { throw new Error('Sign in before starting this session'); });
  await expect(startToBind('s')).rejects.toThrow('Sign in before starting this session');
  expect(life.cancel).toHaveBeenCalledOnce();
});
