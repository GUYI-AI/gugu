import { Emitter } from '@gugu/session-shared';
import { afterEach, expect, it, vi } from 'vitest';
import { defineContract } from '../../api/define';
import { createSupervisedProcess } from '../../process/supervisor';
import type { ChildHandle, ProcessExit } from '../../process/types';
import { createScope } from '../scope';
import { spawnRuntime } from './process-runtime';

afterEach(() => vi.useRealTimers());

it('does not acknowledge messages to a worker that exited before the acknowledgement runs', async () => {
  vi.useFakeTimers();
  const messages = new Emitter<unknown>();
  const exits = new Emitter<ProcessExit>();
  const sent: unknown[] = [];
  const child: ChildHandle = {
    pid: 123,
    send: (message) => { sent.push(message); },
    onMessage: (cb) => messages.subscribe(cb),
    onExit: (cb) => exits.subscribe(cb),
    onStdio: () => () => {},
    onError: () => () => {},
    kill: () => exits.emit({ code: 0 }),
  };
  const managed = await createSupervisedProcess({ entry: 'worker' }, () => child);
  const scope = createScope();
  const starting = spawnRuntime({
    host: { spawn: async () => managed },
    contract: defineContract({}),
    spec: { entry: 'worker' },
    scope,
  });
  await Promise.resolve();
  messages.emit({ kind: 'wire-runtime-signal', event: 'ready' });
  const runtime = await starting;

  messages.emit({ kind: 'result', id: 'first', ok: true, value: null });
  messages.emit({ kind: 'result', id: 'second', ok: true, value: null });
  await vi.runAllTimersAsync();
  expect(sent).toEqual([{ kind: 'wire-runtime-signal', event: 'ack', count: 2 }]);
  sent.length = 0;

  messages.emit({ kind: 'result', id: 'late-result', ok: true, value: null });
  exits.emit({ code: 1 });
  // The supervisor clears its current child before its async exit cleanup finishes.
  expect(managed.pid).toBeUndefined();
  await vi.runAllTimersAsync();
  expect(sent).toEqual([]);
  await runtime.dispose();
  await scope.dispose();
});
