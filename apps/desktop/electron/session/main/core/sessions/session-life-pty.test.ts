import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Gen } from '@gugu/core/local/session-life/types';
import { pendingView, type PendingRow } from './session-life-adapter';

const mocks = vi.hoisted(() => ({
  row: { id: 's', projectId: 'p', providerId: 'amp', runtime: 'pty', workspaceId: 'w', providerSessionId: null, forkedFrom: null },
  sendMessage: vi.fn(),
  router: vi.fn(),
  deferred: [] as string[],
  release: vi.fn(async (_sessionId: string) => {}),
  releaseUnreported: vi.fn(async (_sessionId: string) => {}),
  markLost: vi.fn(async (_sessionId: string, _resumedId: string) => {}),
  exit: null as null | ((exit: { cause: Error; code: number | undefined; signal: undefined }) => void),
  provision: vi.fn(async (_input: object) => ({ guguAgentUserId: 'agent' })),
  status: null as null | ((change: { sessionId: string; reading: { status: string } }) => void),
}));
vi.mock('./getSessions', () => ({ getSessions: async () => [mocks.row] }));
vi.mock('@main/core/projects/utils', () => ({
  persistedWorkspacePath: () => '/repo',
  resolveSession: () => ({ sessions: { sendMessage: mocks.sendMessage, ownsSession: () => false } }),
}));
vi.mock('@main/core/acp/runtime-process/host', () => ({
  provisionStartIdentity: mocks.provision,
  // The real one reads the record of a session that has an engine id, and there is none before the engine wrote it.
  readSessionInjectionFacts: async () => { throw new Error('no record of this session'); },
}));
vi.mock('@main/core/agent-status/agent-status-writer', () => ({
  agentStatusWriter: { on: (_event: string, cb: typeof mocks.status) => { mocks.status = cb; return () => {}; } },
}));
vi.mock('./agent-display-name', () => ({ sessionAgentDisplayName: async () => undefined }));
vi.mock('./session-message-router', () => ({ getSessionMessageRouter: () => mocks.router }));
// What waits for the next turn, put ahead of the row's text (the real one reads the messages table).
vi.mock('./session-deferred-messages', () => ({
  withDeferredMessagesBeforeAdmission: async (_sessionId: string, text: string, admit: (text: string) => Promise<unknown>) =>
    admit([...mocks.deferred.splice(0), text].join('\n\n')),
}));
vi.mock('./hydrateSession', () => ({ spawnPtySession: async () => true, releaseUnusedClaim: mocks.release, releaseUnreportedClaim: mocks.releaseUnreported, markLostRecord: mocks.markLost }));
vi.mock('./pty-engine-life', () => ({ claimPtyEngine: () => {}, onPtyEngineExit: (_id: string, cb: typeof mocks.exit) => { mocks.exit = cb; return () => {}; }, releasePtyEngine: () => {} }));
vi.mock('./session-delivery-live', () => ({ clearDeliveryLive: () => {}, untilDeliveryLive: async () => {} }));
vi.mock('./session-service', () => ({ sessionService: { ensureSessionMounted: async () => {} } }));

import { connectionLaunches } from '../agents/connection-launches';
import { createPtyLegAdapter } from './session-life-pty';
import { sessionLaunchSandboxed } from '../../../../foundation/session-sandbox';

const gen = { attempt: 1 } as unknown as Gen;
const pending = (text: string): PendingRow => ({
  seq: 7 as PendingRow['seq'], sessionId: 's', sentAt: 0, kind: 'inbox-batch', state: 'dispatching', failure: null,
  message: { id: 'row-7', text } as PendingRow['message'], sources: [], turn: { kind: 'prompt', origin: 'communication' }, echoed: null,
});

async function terminal(providerId: string) {
  mocks.row.providerId = providerId;
  const adapter = createPtyLegAdapter('s');
  const signal = new AbortController().signal;
  await adapter.run('identity', {} as never, { gen, signal });
  adapter.onAgent!({} as never, () => {});
  const dispatch = (text: string, steer: boolean, noIdleSignal = false) => adapter.dispatch({ process: { projectId: 'p' }, channel: { noIdleSignal } } as never, pending(text), { gen, signal, steer });
  return { dispatch, busy: (working: boolean) => mocks.status!({ sessionId: 's', reading: { status: working ? 'working' : 'idle' } }) };
}

beforeEach(() => {
  mocks.sendMessage.mockReset().mockResolvedValue({ status: 'accepted', messageId: 'row-7' });
  mocks.router.mockReset();
  mocks.deferred = [];
  mocks.release.mockClear();
  mocks.releaseUnreported.mockClear();
  mocks.markLost.mockClear();
});

describe('terminal leg delivery', () => {
  it('writes a row into a typed terminal that is neither Claude nor Codex, with what waits for its next turn ahead of it', async () => {
    const { dispatch } = await terminal('amp');
    mocks.deferred.push('waiting note');

    await expect(dispatch('@agent hello', false)).resolves.toEqual({ result: 'accepted', nativeReceiptId: null });
    expect(mocks.sendMessage).toHaveBeenCalledExactlyOnceWith(mocks.row, expect.objectContaining({ id: 'row-7', text: 'waiting note\n\n@agent hello' }));
    expect(mocks.router).not.toHaveBeenCalled();
  });

  it('writes a row to a working terminal at once when it steers, and leaves it queued until idle otherwise', async () => {
    const { dispatch, busy } = await terminal('amp');
    busy(true);

    await expect(dispatch('room message', false)).resolves.toEqual({ result: 'agent-busy' });
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    // A row the queue marks eager (a room, App or agent message) is dispatched with steer while the agent works.
    await expect(dispatch('room message', true)).resolves.toEqual({ result: 'accepted', nativeReceiptId: null });
    expect(mocks.sendMessage).toHaveBeenCalledOnce();
  });

  it('steers every inbox row into a working terminal, a human DM too; a chat-UI session holds the DM for the turn end (#5709)', () => {
    const source = (chatKind: 'dm' | 'group') => ({ row: { chatKind, senderUserId: 'owner', senderType: 'human' } }) as unknown as PendingRow['sources'][number];
    const queued = (seq: number, chatKind: 'dm' | 'group') => ({ ...pending('x'), seq: seq as PendingRow['seq'], state: 'queued' as const, sources: [source(chatKind)] });
    const typed = { ...pending('typed'), seq: 3 as PendingRow['seq'], kind: 'ordinary' as const, state: 'queued' as const,
      message: { id: 'typed', text: 'typed', delivery: { queue: true } } as PendingRow['message'] };
    // The queue marks a row eager (dispatched with steer while the agent works); a person's own queued message still waits.
    expect(pendingView([queued(1, 'group'), queued(2, 'dm'), typed], 'pty').eager).toEqual([1, 2]);
    expect(pendingView([queued(1, 'group'), queued(2, 'dm'), typed], 'acp').eager).toEqual([1]);
  });

  it('writes a Claude or Codex terminal through its own channel', async () => {
    mocks.router.mockResolvedValue({ status: 'accepted', messageId: 'row-7' });
    for (const providerId of ['claude', 'codex']) {
      const { dispatch } = await terminal(providerId);
      await expect(dispatch('hello', false)).resolves.toEqual({ result: 'accepted', nativeReceiptId: null });
    }
    expect(mocks.router.mock.calls.map(([sessionId, message]) => [sessionId, message.text])).toEqual([['s', 'hello'], ['s', 'hello']]);
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it('restarts for a changed connection before writing, and leaves a terminal that never says it is idle alone', async () => {
    mocks.router.mockResolvedValue({ status: 'accepted', messageId: 'row-7' });
    const { dispatch } = await terminal('claude');
    const changed = () => connectionLaunches.set('s', { providerId: 'claude', ref: { kind: 'custom', connectionId: 'c' }, route: 'r', stale: true });
    changed();
    await expect(dispatch('hello', false)).resolves.toMatchObject({ result: 'channel-lost' });
    expect(mocks.router).not.toHaveBeenCalled();
    await expect(dispatch('hello', false)).resolves.toMatchObject({ result: 'accepted' });
    changed();
    await expect(dispatch('in the turn', false, true)).resolves.toMatchObject({ result: 'accepted' });
    await expect(dispatch('steered', true)).resolves.toMatchObject({ result: 'accepted' });
    expect(mocks.router).toHaveBeenCalledTimes(3);
    connectionLaunches.clear();
  });
});

it('a fork starts as a session of its own, before its engine has written a record under the id it was born with', async () => {
  Object.assign(mocks.row, { providerSessionId: 's', forkedFrom: { sessionId: 'source' } });
  const identity = createPtyLegAdapter('s').run('identity', {} as never, { gen, signal: new AbortController().signal });
  Object.assign(mocks.row, { providerSessionId: null, forkedFrom: null });
  await expect(identity).resolves.toEqual({ kind: 'bound', agentUserId: 'agent' });
  // Named after its source it would be a side chat: no identity, so no message could ever reach it.
  expect(mocks.provision.mock.lastCall![0]).not.toHaveProperty('sourceSessionId');
});

describe('a first terminal start whose engine ends', () => {
  async function run(upTo: 'process' | 'channel', providerSessionId: string | null, endedBy: 'person' | 'itself' = 'person') {
    Object.assign(mocks.row, { providerId: 'amp', providerSessionId });
    const adapter = createPtyLegAdapter('s');
    const ctx = { gen, signal: new AbortController().signal };
    await adapter.run('identity', {} as never, ctx);
    await adapter.run('process', {} as never, ctx);
    adapter.onExit({} as never, () => {});
    if (upTo === 'channel') await adapter.run('channel', {} as never, ctx);
    if (endedBy === 'itself') mocks.exit!({ cause: new Error('exit code 3'), code: 3, signal: undefined });
    expect(sessionLaunchSandboxed('s')).toBe(false);
    await adapter.teardown({ process: { projectId: 'p' } } as never, { gen } as never);
    expect(sessionLaunchSandboxed('s')).toBeNull();
    Object.assign(mocks.row, { providerSessionId: null });
  }

  it('before its channel came up: gives back the id it claimed, so the retry is a first start and not a resume', async () => {
    await run('process', null);
    expect(mocks.release).toHaveBeenCalledExactlyOnceWith('s');
  });

  it('after its channel came up, or on a resume: keeps the id', async () => {
    await run('channel', null);
    await run('process', 'thread-1');
    expect(mocks.release).not.toHaveBeenCalled();
  });

  // OpenCode's channel is up as soon as its terminal is spawned, before its engine named a session.
  it('by itself after its channel came up: gives the id back if the engine never named a session', async () => {
    await run('channel', null, 'itself');
    expect(mocks.releaseUnreported).toHaveBeenCalledExactlyOnceWith('s');
    expect(mocks.release).not.toHaveBeenCalled();
  });

  it('stopped by a person after its channel came up, or on a resume: the startup prompt is not sent again', async () => {
    await run('channel', null);
    await run('channel', 'thread-1', 'itself');
    expect(mocks.releaseUnreported).not.toHaveBeenCalled();
  });

  it('asks for the record only after a resume whose engine ended by itself', async () => {
    await run('channel', null, 'itself');
    await run('channel', 'thread-1');
    expect(mocks.markLost).not.toHaveBeenCalled();
    await run('process', 'thread-1', 'itself');
    expect(mocks.markLost).toHaveBeenCalledExactlyOnceWith('s', 'thread-1');
  });
});
