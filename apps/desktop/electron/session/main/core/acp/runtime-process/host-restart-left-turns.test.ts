import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// A worker that restarts mid-turn (user 119319): the host commits the turn it was running (`commitLeftRunningTurns`).
// A session started on the restarted worker runs a turn the fold reads; read before that commit's line, the dead turn
// is stored from its record alone and drawn twice once the line comes.

const h = vi.hoisted(() => {
  // Each commit waits until the test releases it, in the order they began.
  const pending: Array<() => void> = [];
  const commit = vi.fn(() => new Promise<string[]>((resolve) => { pending.push(() => resolve([])); }));
  const restarted = new Set<() => void>();
  const logError = vi.fn();
  // Every client call answers; every event a subscription that never fires.
  const client: object = new Proxy({}, {
    get: () => Object.assign(vi.fn(async () => ({ success: true, data: undefined })), { subscribe: vi.fn(async () => () => {}) }),
  });
  const handle = {
    client,
    process: { pid: 1, onExit: () => () => {} },
    scope: { add: () => {} },
    onRestarted: (cb: () => void) => { restarted.add(cb); return () => restarted.delete(cb); },
  };
  return { commit, release: () => pending.shift()?.(), restarted, logError, handle };
});

vi.mock('@gugu/session-wire/worker', () => ({
  lazyWorker: (_spec: unknown, options: { onSpawned: (handle: unknown) => Promise<void> }) => {
    let spawned: Promise<unknown> | null = null;
    return { get: () => (spawned ??= options.onSpawned(h.handle).then(() => h.handle)), peek: async () => null, dispose: async () => {} };
  },
}));
vi.mock('@gugu/session-wire/api', async (original) => ({ ...(await original<object>()), exposeWireToWindows: () => () => {} }));
vi.mock('@main/lib/host-ipc', () => ({ getHostIpc: () => ({}) }));
vi.mock('@main/core/sessions/session-journal', async (original) => ({
  ...(await original<object>()), commitLeftRunningTurns: h.commit, keepLeftHeldTurnsWhole: async () => {},
}));
vi.mock('../running-turns', () => ({ watchRunningTurns: async () => ({ dispose: () => {}, committed: async () => {} }) }));
vi.mock('./native-prompt-preparation', () => ({ connectNativePromptPreparation: async () => () => {} }));
vi.mock('../idle-compaction-setting', () => ({ pushIdleCompactionSetting: async () => {} }));
vi.mock('@main/core/sessions/session-conversation-live', () => ({
  openNativeConversationPreviews: () => ({ reset: () => {}, dispose: () => {}, update: async () => {} }),
}));
vi.mock('@main/core/acp/emdash-platform-injector', async (original) => ({
  ...(await original<object>()), releaseEmdashPlatformSession: async () => {},
}));
vi.mock('@main/lib/logger', async (original) => {
  const real = await original<{ log: object }>();
  return { ...real, log: new Proxy(real.log, { get: (target, key) => key === 'error' ? h.logError : Reflect.get(target, key) }) };
});

import { acpWorkerLease, LEFT_TURNS_COMMIT_WAIT_MS } from './host';

const restart = () => { for (const cb of h.restarted) cb(); };
/** Whether `promise` has settled once pending callbacks and timers due now have run. */
async function settled(promise: Promise<unknown>): Promise<boolean> {
  let done = false;
  void promise.then(() => { done = true; });
  await vi.advanceTimersByTimeAsync(0);
  return done;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('a session starts on a restarted worker only once the turns the old worker was running are committed', async () => {
  await acpWorkerLease('s');
  restart();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.commit).toHaveBeenCalledTimes(1);

  const lease = acpWorkerLease('s');
  expect(await settled(lease)).toBe(false);
  h.release();
  expect(await settled(lease)).toBe(true);
  expect(h.logError).not.toHaveBeenCalled();
});

it('after two restarts in a row, a session starts once both commits are done', async () => {
  h.commit.mockClear();
  restart();
  restart();
  await vi.advanceTimersByTimeAsync(0);
  // The second restart's commit waits for the first.
  expect(h.commit).toHaveBeenCalledTimes(1);

  const lease = acpWorkerLease('s');
  h.release();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.commit).toHaveBeenCalledTimes(2);
  expect(await settled(lease)).toBe(false);
  h.release();
  expect(await settled(lease)).toBe(true);
  expect(h.logError).not.toHaveBeenCalled();
});

// Last: its commit never ends, and every later lease would wait on it.
it('a commit that never ends holds a session start for the cap only, and says so', async () => {
  restart();
  const lease = acpWorkerLease('s-hung');
  await vi.advanceTimersByTimeAsync(LEFT_TURNS_COMMIT_WAIT_MS - 1);
  expect(await settled(lease)).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(await settled(lease)).toBe(true);
  expect(h.logError).toHaveBeenCalledWith(expect.stringMatching(/not committed in time/),
    { sessionId: 's-hung', waitedMs: LEFT_TURNS_COMMIT_WAIT_MS });
});
