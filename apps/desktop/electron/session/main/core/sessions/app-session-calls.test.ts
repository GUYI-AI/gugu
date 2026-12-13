import { expect, it } from 'vitest';
import { snapshotAppSessionCalls, withAppProgramAccess } from './app-session-calls';

it('a snapshot stops only the calls running when it was taken, never a later turn\'s', async () => {
  const signals: AbortSignal[] = [];
  const call = () => withAppProgramAccess('app', undefined, signal => new Promise<void>(resolve => { signals.push(signal); signal.addEventListener('abort', () => resolve()); }), 'task');
  const earlier = call();
  earlier.catch(() => {});
  await Promise.resolve();
  const stop = snapshotAppSessionCalls('task');
  const later = call();
  later.catch(() => {});
  await Promise.resolve();
  stop();
  expect(signals.map(signal => signal.aborted)).toEqual([true, false]);
  await expect(earlier).rejects.toThrow('stopped');
  snapshotAppSessionCalls('task')();
  await expect(later).rejects.toThrow('stopped');
});
