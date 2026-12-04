import { Worker } from 'node:worker_threads';
import { afterEach, expect, it } from 'vitest';
import { createFoldClient, type FoldClient } from './fold-client';
import { foldHeapQuota, mainHeap } from './fold-admission';
import type { FoldRequest } from './fold';

// Self-check with real threads and real heap readings (synthetic folds): the quota keeps a fold waiting, and a fold always
// starts when nothing else runs. Each synthetic fold holds `mb` MB on its thread's heap for `ms` milliseconds.
const SYNTHETIC_FOLD = `
const { parentPort } = require('node:worker_threads');
parentPort.on('message', ({ id, request }) => {
  const { mb, ms } = JSON.parse(request.userData);
  const held = Array.from({ length: mb }, () => new Array(128 * 1024).fill(id));
  parentPort.postMessage({ id, started: { fileBytes: mb, at: Date.now() } });
  setTimeout(() => parentPort.postMessage({ id, head: { held: held.length } }), ms);
});`;

const MB = 1024 * 1024;
const clients: FoldClient[] = [];
afterEach(async () => { while (clients.length) await clients.pop()!.dispose(); });

const fold = (sessionId: string, mb: number, ms: number): FoldRequest => ({ sessionId, userData: JSON.stringify({ mb, ms }),
  locator: { harness: 'claude', providerSessionId: sessionId, roots: [] } });

function client(estimates: Record<string, number>) {
  const events: { event: string; sessionId: string; detail: Record<string, unknown> }[] = [];
  const workers: Worker[] = [];
  const created = createFoldClient(() => {}, () => { const worker = new Worker(SYNTHETIC_FOLD, { eval: true }); workers.push(worker); return worker; },
    (event, detail) => events.push({ event, sessionId: String(detail.sessionId), detail }), undefined,
    { threads: 2, estimate: async request => estimates[request.sessionId]!, mainHeap });
  clients.push(created);
  return { fold: created.fold, events, workers };
}

it('holds a fold that does not fit beside a running one, then runs it once the heap is free', async () => {
  // Size the estimates against the live quota: either fold alone fits, both together do not.
  const quota = foldHeapQuota({ ...mainHeap(), workerUsed: [] });
  const { fold: run, events } = client({ first: 0.6 * quota, second: 0.6 * quota });
  const first = run(fold('first', 64, 300));
  const second = run(fold('second', 64, 50));
  await first;
  const firstDone = events.findIndex(entry => entry.event === 'sessionTimeline: fold finished' && entry.sessionId === 'first');
  const waited = events.findIndex(entry => entry.event === 'sessionTimeline: fold waiting for heap' && entry.sessionId === 'second');
  expect(waited).toBeGreaterThan(-1);
  expect(waited).toBeLessThan(firstDone);
  await second;
  const admitted = events.findIndex(entry => entry.event === 'sessionTimeline: fold admitted' && entry.sessionId === 'second');
  expect(admitted).toBeGreaterThan(firstDone);
  expect(events[waited]!.detail.quotaBytes).toEqual(expect.any(Number));
}, 20_000);

it('lets folds that fit run side by side on separate threads, measured from real thread heaps', async () => {
  const { fold: run, events, workers } = client({ a: 8 * MB, b: 8 * MB });
  const a = run(fold('a', 16, 300));
  const b = run(fold('b', 16, 300));
  await Promise.all([a, b]);
  const admitted = events.filter(entry => entry.event === 'sessionTimeline: fold admitted');
  expect(admitted.map(entry => entry.detail.running)).toEqual([0, 1]);
  expect(workers).toHaveLength(2);
}, 20_000);

it('starts a fold whose estimate exceeds the whole heap when nothing else runs', async () => {
  const { fold: run, events } = client({ huge: Number.MAX_SAFE_INTEGER, unknown: Infinity });
  await run(fold('huge', 32, 10));
  await run(fold('unknown', 32, 10));
  expect(events.filter(entry => entry.event === 'sessionTimeline: fold admitted').map(entry => entry.sessionId)).toEqual(['huge', 'unknown']);
}, 20_000);
