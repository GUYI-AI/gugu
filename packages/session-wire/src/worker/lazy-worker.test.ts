import { describe, expect, it, vi } from 'vitest';

const spawned = vi.hoisted(() => ({ count: 0, calls: [] as string[] }));
vi.mock('./spawn-worker', () => ({
  spawnWorker: async () => {
    spawned.count++;
    return {
      connection: {
        call: async (path: string) => { spawned.calls.push(path); return 'answer'; },
        onDisconnect: () => () => {},
      },
      dispose: async () => {},
    };
  },
}));

import { lazyWorker } from './lazy-worker';

describe('lazyWorker connection', () => {
  it('starts the worker on the first request, not when the connection is taken or listened to', async () => {
    const worker = lazyWorker({ name: 'probe', contract: {}, entry: 'probe.js' } as never);
    const connection = worker.connection();
    connection.onDisconnect(() => {});
    expect(spawned.count).toBe(0);
    expect(() => connection.openBlobConsumer('blob-1')).toThrow(/before the worker was started/);
    expect(spawned.count).toBe(0);

    await expect(connection.call('agents.list', undefined)).resolves.toBe('answer');
    await connection.call('agents.list', undefined);
    expect(spawned.count).toBe(1);
    expect(spawned.calls).toEqual(['agents.list', 'agents.list']);
  });
});
