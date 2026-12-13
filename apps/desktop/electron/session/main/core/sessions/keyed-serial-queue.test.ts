import { describe, expect, it } from 'vitest';
import { keyedSerialQueue } from './keyed-serial-queue';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}

describe('keyedSerialQueue', () => {
  it('starts a key\'s next task only after the previous one settled', async () => {
    const queue = keyedSerialQueue();
    const gate = deferred();
    const order: string[] = [];
    const first = queue('s1', async () => { order.push('first:start'); await gate.promise; order.push('first:end'); return 1; });
    const second = queue('s1', async () => { order.push('second'); return 2; });
    await Promise.resolve();
    expect(order).toEqual(['first:start']);
    gate.resolve();
    await expect(first).resolves.toBe(1);
    await expect(second).resolves.toBe(2);
    expect(order).toEqual(['first:start', 'first:end', 'second']);
  });

  it('runs the next task after a failed one, and gives the failure only to its own caller', async () => {
    const queue = keyedSerialQueue();
    const failing = queue('s1', async () => { throw new Error('boom'); });
    const next = queue('s1', async () => 'ran');
    await expect(failing).rejects.toThrow('boom');
    await expect(next).resolves.toBe('ran');
  });

  it('does not hold one key behind another', async () => {
    const queue = keyedSerialQueue();
    const gate = deferred();
    const blocked = queue('s1', () => gate.promise);
    await expect(queue('s2', async () => 'free')).resolves.toBe('free');
    gate.resolve();
    await blocked;
  });

  it('keeps two queues apart, so a task of one may wait on the same key in the other', async () => {
    const outer = keyedSerialQueue();
    const inner = keyedSerialQueue();
    await expect(outer('s1', () => inner('s1', async () => 'nested'))).resolves.toBe('nested');
  });
});
