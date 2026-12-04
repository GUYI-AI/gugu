import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { build } from 'esbuild';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  initializeDisplayLease, tryWithDisplayGcLease, withDisplayReadLease, type DisplayLeaseSession,
} from './display-lease';

let session: DisplayLeaseSession;
beforeEach(async () => {
  session = { userData: await mkdtemp(join(tmpdir(), 'gugu-display-lease-')), sessionId: 'display-test' };
  await initializeDisplayLease(session);
});
afterEach(async () => { await rm(session.userData, { recursive: true, force: true }); });

it('waits asynchronously for an exclusive lease, supports cancellation, and releases after errors', async () => {
  const occupied = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const gc = tryWithDisplayGcLease(session, async () => {
    occupied.resolve();
    await finish.promise;
    throw new Error('reclamation failed');
  });
  try {
    await occupied.promise;
    const cancel = new AbortController();
    const read = withDisplayReadLease(session, async () => {
      throw new Error('read should be blocked');
    }, cancel.signal);
    cancel.abort();
    await expect(read).rejects.toMatchObject({ name: 'AbortError' });
  } finally {
    finish.resolve();
    await expect(gc).rejects.toThrow('reclamation failed');
  }
  await expect(withDisplayReadLease(session, async () => { throw new Error('read failed'); })).rejects.toThrow('read failed');
  await expect(tryWithDisplayGcLease(session, async () => 42)).resolves.toEqual({ acquired: true, value: 42 });
});

it('releases the lease if a read is cancelled immediately before its callback', async () => {
  const controller = new AbortController();
  const work = vi.fn(async () => 42);
  const read = withDisplayReadLease(session, work, controller.signal);
  controller.abort();
  await expect(read).rejects.toMatchObject({ name: 'AbortError' });
  expect(work).not.toHaveBeenCalled();
  await expect(tryWithDisplayGcLease(session, async () => 42)).resolves.toEqual({ acquired: true, value: 42 });
});

it('admits two real worker readers, releases a failed exclusive attempt, and survives abrupt worker exit', async () => {
  const binding = createRequire(import.meta.url).resolve(resolve('apps/desktop/session-tooling/node-deps/node_modules/better-sqlite3'));
  const built = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('.', import.meta.url)),
      loader: 'js',
      contents: `
        const { parentPort, workerData } = require('node:worker_threads');
        const { withDisplayReadLease } = require('./display-lease.ts');
        withDisplayReadLease(workerData, async () => {
          const release = new Promise(resolve => parentPort.once('message', resolve));
          parentPort.postMessage('held');
          await release;
        }).then(() => parentPort.close(), error => { setImmediate(() => { throw error; }); });
      `,
    },
    bundle: true, platform: 'node', format: 'cjs', write: false,
    plugins: [{
      name: 'native-sqlite-test-binding',
      setup(builder) { builder.onResolve({ filter: /^better-sqlite3$/ }, () => ({ path: binding, external: true })); },
    }],
  });
  const workers: Worker[] = [];
  const reader = async () => {
    const worker = new Worker(built.outputFiles[0].text, { eval: true, execArgv: [], workerData: session });
    workers.push(worker);
    expect(await once(worker, 'message')).toEqual(['held']);
    return worker;
  };
  try {
    const first = await reader();
    const second = await reader();
    const gc = async () => tryWithDisplayGcLease(session, async () => 'collected');
    await expect(gc()).resolves.toEqual({ acquired: false });
    const third = await reader();
    const exited = once(first, 'exit');
    first.postMessage('release');
    await exited;
    await second.terminate();
    await expect(gc()).resolves.toEqual({ acquired: false });
    await third.terminate();
    await expect(gc()).resolves.toEqual({ acquired: true, value: 'collected' });
  } finally { await Promise.all(workers.map(worker => worker.terminate())); }
});
