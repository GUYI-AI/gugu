import { expect, it, vi } from 'vitest';

// A worker that restarts mid-turn (user 119319): the host commits the turn it was running (`commitLeftRunningTurns`).
// A session started on the restarted worker runs a turn the fold reads; read before that commit's line, the dead turn
// is stored from its record alone and drawn twice once the line comes.

const h = vi.hoisted(() => {
  let release = (): void => {};
  const commit = vi.fn(() => new Promise<string[]>((resolve) => { release = () => resolve([]); }));
  const restarted = new Set<() => void>();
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
  return { commit, release: () => release(), restarted, handle };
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

import { acpWorkerLease } from './host';

it('a session starts on a restarted worker only once the turns the old worker was running are committed', async () => {
  await acpWorkerLease();
  for (const cb of h.restarted) cb();
  expect(h.commit).toHaveBeenCalledTimes(1);

  let leased = false;
  const lease = acpWorkerLease().then(() => { leased = true; });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(leased).toBe(false);

  h.release();
  await lease;
  expect(leased).toBe(true);
});
