import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Gen } from '@gugu/core/local/session-life/types';
import { pendingView, type PendingRow } from './session-life-adapter';

const mocks = vi.hoisted(() => ({
  row: { id: 's', projectId: 'p', providerId: 'amp', runtime: 'pty', workspaceId: 'w', providerSessionId: null, forkedFrom: null },
  sendMessage: vi.fn(),
  router: vi.fn(),
  deferred: [] as string[],
  status: null as null | ((change: { sessionId: string; reading: { status: string } }) => void),
}));
vi.mock('./getSessions', () => ({ getSessions: async () => [mocks.row] }));
vi.mock('@main/core/projects/utils', () => ({
  persistedWorkspacePath: () => '/repo',
  resolveSession: () => ({ sessions: { sendMessage: mocks.sendMessage } }),
}));
vi.mock('@main/core/acp/runtime-process/host', () => ({
  provisionStartIdentity: async () => ({ guguAgentUserId: 'agent' }),
  readSessionInjectionFacts: async () => ({}),
}));
vi.mock('@main/core/agent-status/agent-status-writer', () => ({
  agentStatusWriter: { on: (_event: string, cb: typeof mocks.status) => { mocks.status = cb; return () => {}; } },
}));
vi.mock('./session-message-router', () => ({ getSessionMessageRouter: () => mocks.router }));
// What waits for the next turn, put ahead of the row's text (the real one reads the messages table).
vi.mock('./session-deferred-messages', () => ({
  withDeferredMessagesBeforeAdmission: async (_sessionId: string, text: string, admit: (text: string) => Promise<unknown>) =>
    admit([...mocks.deferred.splice(0), text].join('\n\n')),
}));
vi.mock('./hydrateSession', () => ({ spawnPtySession: async () => true }));
vi.mock('./pty-engine-life', () => ({ claimPtyEngine: () => {}, onPtyEngineExit: () => () => {}, releasePtyEngine: () => {} }));
vi.mock('./session-delivery-live', () => ({ clearDeliveryLive: () => {}, untilDeliveryLive: async () => {} }));
vi.mock('./session-service', () => ({ sessionService: { ensureSessionMounted: async () => {} } }));

import { createPtyLegAdapter } from './session-life-pty';

const gen = { auth: 1, attempt: 1 } as unknown as Gen;
const pending = (text: string): PendingRow => ({
  seq: 7 as PendingRow['seq'], sessionId: 's', sentAt: 0, kind: 'inbox-batch', state: 'dispatching', failure: null,
  message: { id: 'row-7', text } as PendingRow['message'], sources: [], turn: { kind: 'prompt', origin: 'communication' },
});

async function terminal(providerId: string) {
  mocks.row.providerId = providerId;
  const adapter = createPtyLegAdapter('s');
  const signal = new AbortController().signal;
  await adapter.run('identity', {} as never, { gen, signal });
  adapter.onAgent!({} as never, () => {});
  const dispatch = (text: string, steer: boolean) => adapter.dispatch({ process: { projectId: 'p' } } as never, pending(text), { gen, signal, steer });
  return { dispatch, busy: (working: boolean) => mocks.status!({ sessionId: 's', reading: { status: working ? 'working' : 'idle' } }) };
}

beforeEach(() => {
  mocks.sendMessage.mockReset().mockResolvedValue({ status: 'accepted', messageId: 'row-7' });
  mocks.router.mockReset();
  mocks.deferred = [];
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
});
