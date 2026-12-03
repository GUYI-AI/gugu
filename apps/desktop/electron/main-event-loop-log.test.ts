import { expect, it } from 'vitest';
import { logMainEventLoopStalls } from './main-event-loop-log';

it('logs a real event-loop stall and stops observing when disposed', async () => {
  const seen: number[] = [];
  const stop = logMainEventLoopStalls(detail => seen.push(detail.durationMs));
  try {
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(seen).toEqual([]);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2200);
    await new Promise(resolve => setTimeout(resolve, 1100));
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBeGreaterThan(2000);
  } finally { stop(); }
  const count = seen.length;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2200);
  await new Promise(resolve => setTimeout(resolve, 1100));
  expect(seen).toHaveLength(count);
}, 15000);
