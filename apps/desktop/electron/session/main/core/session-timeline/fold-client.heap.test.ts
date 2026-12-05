import { Worker } from 'node:worker_threads';
import { afterEach, expect, it } from 'vitest';
import { createFoldClient, type FoldClient } from './fold-client';
import { FoldHeapShortError, foldHeapQuota, mainHeap, type FoldHeapReading } from './fold-admission';
import type { FoldRequest } from './fold';

// Self-check with real threads and real heap readings (synthetic folds): the quota keeps a fold waiting, and a fold that
// does not fit with nothing else running is refused until the heap has room. Each synthetic fold holds `mb` MB on its thread's heap for `ms` milliseconds.
const SYNTHETIC_FOLD = `
const { parentPort } = require('node:worker_threads');
parentPort.on('message', ({ id, request }) => {
  const { mb, ms } = JSON.parse(request.sessionId.split('|')[1]);
  const held = Array.from({ length: mb }, () => new Array(128 * 1024).fill(id));
  parentPort.postMessage({ id, started: { at: Date.now() } });
  setTimeout(() => {
    parentPort.postMessage({ id, head: { held: held.length, parser: { transcript: { committed: [] } } }, turns: 0 });
    parentPort.postMessage({ id, done: true });
  }, ms);
});`;

const MB = 1024 * 1024;
const clients: FoldClient[] = [];
afterEach(async () => { while (clients.length) await clients.pop()!.dispose(); });

const fold = (name: string, mb: number, ms: number, checkpoint = name): FoldRequest => ({
  sessionId: `${name}|${JSON.stringify({ mb, ms })}`, checkpoint,
  locator: { harness: 'claude', providerSessionId: name, roots: [] },
});

function client(estimateBytes: number, heap: () => Pick<FoldHeapReading, 'limit' | 'mainUsed'> = mainHeap, heapFreed?: () => void) {
  const events: { event: string; name: string; detail: Record<string, unknown> }[] = [];
  const workers: Worker[] = [];
  const created = createFoldClient(() => {},
    (event, detail) => events.push({ event, name: String(detail.sessionId).split('|')[0]!, detail }),
    heapFreed, { threads: 2, estimate: () => estimateBytes, marginBytes: 0, mainHeap: heap },
    () => { const worker = new Worker(SYNTHETIC_FOLD, { eval: true }); workers.push(worker); return worker; });
  clients.push(created);
  const at = (event: string, name: string) => events.findIndex(entry => entry.event === `sessionTimeline: fold ${event}` && entry.name === name);
  return { fold: created.fold, events, workers, at };
}

it('holds a fold that does not fit beside a running one, then runs it once the heap is free', async () => {
  // Size the estimate against the live quota: one fold alone fits, two together do not.
  const { fold: run, events, at } = client(0.6 * foldHeapQuota({ ...mainHeap(), workerUsed: [] }, 0));
  const first = run(fold('first', 64, 300));
  const second = run(fold('second', 64, 50));
  await first;
  await second;
  expect(at('waiting for heap', 'second')).toBeGreaterThan(-1);
  expect(at('waiting for heap', 'second')).toBeLessThan(at('finished', 'first'));
  expect(at('admitted', 'second')).toBeGreaterThan(at('finished', 'first'));
  expect(events[at('waiting for heap', 'second')]!.detail.quotaBytes).toEqual(expect.any(Number));
}, 20_000);

it('lets folds that fit run side by side on separate threads, measured from real thread heaps', async () => {
  const { fold: run, events, workers } = client(8 * MB);
  await Promise.all([run(fold('a', 16, 300)), run(fold('b', 16, 300))]);
  expect(events.filter(entry => entry.event === 'sessionTimeline: fold admitted').map(entry => entry.detail.running)).toEqual([0, 1]);
  expect(workers).toHaveLength(2);
}, 20_000);

it('refuses a fold that does not fit with nothing else running, and reports when the heap has room again', async () => {
  const limit = 4 * 1024 * MB;
  let mainUsed = limit;
  let freed = 0;
  const { fold: run, events, workers } = client(8 * MB, () => ({ limit, mainUsed }), () => { freed += 1; });
  await expect(run(fold('short', 8, 10))).rejects.toBeInstanceOf(FoldHeapShortError);
  expect(workers).toHaveLength(0);
  expect(events.filter(entry => entry.event === 'sessionTimeline: fold refused for heap').map(entry => entry.name)).toEqual(['short']);
  mainUsed = 0;
  await expect.poll(() => freed, { timeout: 10_000 }).toBe(1);
  await run(fold('short', 8, 10));
}, 20_000);

it('runs two folds of one checkpoint one after the other', async () => {
  const { fold: run, at } = client(MB);
  await Promise.all([run(fold('one', 8, 200, 'same')), run(fold('two', 8, 10, 'same'))]);
  expect(at('admitted', 'two')).toBeGreaterThan(at('finished', 'one'));
}, 20_000);
