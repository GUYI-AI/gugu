// @vitest-environment jsdom
/**
 * The history window the chat list reads off the store: who draws the pages (`historyManagedByHost`), which start of
 * the history a reader holds (`historyEpoch`), whether an older page is there (`canLoadOlderHistory`), and how a side
 * chat pages back through its runtime (`loadOlderHistory`). Then what a session the host closed leaves behind
 * (`_onSessionClosedByHost`): the record stays, the handle waits for the session to come back.
 *
 * Bridge and dynamic import as in `acp-chat-store.session-absent.test.ts` (it says why).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reaction, runInAction } from 'mobx';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import type { HistoryCursor } from '@gugu/session-core/acp/client';
import { host, installAcpChatStoreHost, replica } from './acp-chat-store.test-host';

vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: () => {} }));
vi.mock('./queue-native-input', () => ({ sendThroughCustody: vi.fn(async () => {}), canQueueNativeInput: () => false }));
const storedQueue = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => [] as unknown[]));
vi.mock('@renderer/lib/acp/runtime-client', () => ({ getAcpRuntimeClient: async () => ({ getStoredQueue: storedQueue }) }));

installAcpChatStoreHost();
const { AcpChatStore } = await import('./acp-chat-store');
// app-state-ref is bound when app-state loads; this import loaded app-state only through modules that read the ref.
await import('@renderer/lib/stores/app-state');
const { log } = await import('@renderer/utils/logger');

type Store = InstanceType<typeof AcpChatStore>;
type Internals = {
  session: unknown;
  _history: unknown;
  _historyGeneration: number;
  _transcriptReleased: boolean;
  _olderHistoryTurns: TranscriptTurn[];
  _olderCursor: number | null | undefined;
  _bootstrapped: boolean;
  _bootstrapsInFlight: number;
  _openHistory: (generation: number) => Promise<void>;
  _resetHistoryState: () => void;
  _takeRuntimePage: (page: unknown) => void;
  _mountBootstrapSession: (session: unknown) => void;
  _subscribeLiveSession: (session: unknown) => void;
  _runBootstrap: (options?: unknown) => Promise<void>;
};

// `startedAt`: a side chat draws the turns opened in it, not the context replayed into the fork (`sideChatOwnTurns`).
const turn = (id: string, seq: number): TranscriptTurn =>
  ({ id, seq, initiator: 'user', startedAt: 1000 + seq, items: [] }) as unknown as TranscriptTurn;
const ids = (turns: readonly TranscriptTurn[]) => turns.map((t) => t.id);

/** The runtime's `getHistory` paging: the last `limit` turns before `before`, oldest first; a cursor only on a full page. */
function runtime(count: number) {
  const turns = Array.from({ length: count }, (_, seq) => turn(`r${seq}`, seq));
  const cursor: HistoryCursor = { epoch: 'runtime', seq: count };
  const page = (before: number | undefined, limit: number) => {
    const requested = (before === undefined ? turns : turns.filter((t) => t.seq < before)).slice(-limit);
    return { turns: requested, nextCursor: requested.length === limit ? requested[0]!.seq : null, cursor, reset: false, count };
  };
  const getHistory = vi.fn(async (before: number | undefined, limit = 50) => ({ success: true as const, data: page(before, limit) }));
  return { turns, page, getHistory, session: { getHistory, dispose() {} } };
}

let n = 0;
function makeStore(runtimeView?: ConstructorParameters<typeof AcpChatStore>[2]) {
  n += 1;
  const store = new AcpChatStore(`conv-window-${n}`, 'proj-1', runtimeView);
  return { store, internals: store as unknown as Internals };
}
/** A side chat: a runtime-only fork, whose history is its runtime's. */
const sideChat = () => makeStore({ id: `side-window-${n + 1}`, forkFromProviderSessionId: 'native-parent' });

/** A side chat attached with the newest page of `count` runtime turns in hand. */
function pagedSideChat(count: number) {
  const { store, internals } = sideChat();
  const rt = runtime(count);
  internals.session = rt.session;
  internals._takeRuntimePage(rt.page(undefined, 100));
  rt.getHistory.mockClear();
  return { store, internals, rt };
}

beforeEach(() => {
  host.show([]);
  storedQueue.mockClear();
});
afterEach(() => vi.restoreAllMocks());

describe('what the list reads off the store', () => {
  it('the timeline draws the pages it reads; a side chat hands each page to the list', () => {
    const main = makeStore().store;
    const side = sideChat().store;
    expect(main.historyManagedByHost).toBe(true);
    expect(side.historyManagedByHost).toBe(false);
    main.dispose();
    side.dispose();
  });

  it('an older page is there when the timeline says so; for a side chat, once a page left a numeric cursor', async () => {
    const { store, internals } = makeStore();
    await internals._openHistory(internals._historyGeneration);
    expect(store.canLoadOlderHistory).toBe(false);
    const older = vi.fn(async () => [turn('t0', 0)]);
    internals._history = { hasOlder: true, older, close() {} };
    expect(store.canLoadOlderHistory).toBe(true);

    const side = sideChat();
    expect(side.internals._olderCursor).toBeUndefined();
    expect(side.store.canLoadOlderHistory, 'no page read yet').toBe(false);
    side.internals._takeRuntimePage(runtime(150).page(undefined, 100));
    expect(side.internals._olderCursor).toBe(50);
    expect(side.store.canLoadOlderHistory).toBe(true);
    side.internals._takeRuntimePage(runtime(20).page(undefined, 100));
    expect(side.internals._olderCursor, 'the whole history fit one page').toBeNull();
    expect(side.store.canLoadOlderHistory).toBe(false);
    store.dispose();
    side.store.dispose();
  });

  it.each([false, true])('restores a saved item after three older pages only when found (present=%s)', async present => {
    const { store, internals } = makeStore();
    const history = Array.from({ length: 2150 }, (_, seq) => turn('older-' + seq, seq));
    if (present) history[1800]!.items.push({ kind: 'message', id: 'saved-item', seq: 1, role: 'user', text: 'saved' });
    const turns = history.slice(-50);
    const older = vi.fn(async () => {
      const before = turns[0]!.seq;
      const page = history.slice(Math.max(0, before - 100), before);
      turns.unshift(...page);
      return page;
    });
    internals._history = { state: { turns, terminals: [] }, open: async () => {}, get hasOlder() { return turns[0]!.seq > 0; }, older, close() {} };
    try {
      const anchor = { kind: 'anchor', itemId: present ? 'saved-item:self' : 'former-running-turn:process:head', edge: 'top', offset: 0 } as const;
      store.chatState.scroll.set(anchor);
      await internals._openHistory(internals._historyGeneration);
      expect(older).toHaveBeenCalledTimes(3);
      expect(turns).toHaveLength(350);
      expect(store.chatState.scroll.get()).toEqual(present ? anchor : { kind: 'tail' });
      expect(store.canLoadOlderHistory).toBe(true);
      // Each subsequent manual request reads the next page all the way to the first turn.
      for (let pages = 0; pages < 18; pages++) expect(await store.loadOlderHistory()).toHaveLength(100);
      expect(older).toHaveBeenCalledTimes(21);
      expect(turns[0]?.id).toBe('older-0');
      expect(turns).toHaveLength(2150);
      expect(store.canLoadOlderHistory).toBe(false);
    } finally { store.dispose(); }
  });

  it('historyEpoch is the history generation: starting the history over moves it, reading a page does not', async () => {
    const { store, internals } = pagedSideChat(250);
    const epoch = store.historyEpoch;
    expect(epoch).toBe(internals._historyGeneration);
    await store.loadOlderHistory();
    expect(store.historyEpoch).toBe(epoch);
    internals._resetHistoryState();
    expect(store.historyEpoch).toBe(epoch + 1);
    store.dispose();
  });
});

describe('a side chat pages back through its runtime', () => {
  it('each page goes in front of the ones held, moves the cursor and comes back oldest first, until the top', async () => {
    const { store, internals, rt } = pagedSideChat(250);
    expect(internals._olderCursor).toBe(150);

    expect(ids(await store.loadOlderHistory())).toEqual(ids(rt.turns.slice(50, 150)));
    expect(rt.getHistory).toHaveBeenLastCalledWith(150, 100);
    expect(internals._olderCursor).toBe(50);
    expect(ids(internals._olderHistoryTurns)).toEqual(ids(rt.turns.slice(50, 150)));

    expect(ids(await store.loadOlderHistory())).toEqual(ids(rt.turns.slice(0, 50)));
    expect(rt.getHistory).toHaveBeenLastCalledWith(50, 100);
    expect(internals._olderCursor).toBeNull();
    expect(ids(internals._olderHistoryTurns)).toEqual(ids(rt.turns.slice(0, 150)));
    expect(store.canLoadOlderHistory).toBe(false);

    expect(await store.loadOlderHistory(), 'at the top: quietly nothing').toEqual([]);
    expect(rt.getHistory).toHaveBeenCalledTimes(2);
    store.dispose();
  });

  it('a page the list drew reaches the readers of the finished turns (the edited files)', async () => {
    const { store } = pagedSideChat(250);
    const told: string[][] = [];
    const stop = reaction(() => store.committedTurns, (turns) => { told.push(ids(turns)); });
    const page = await store.loadOlderHistory();
    // What the list does with a page it is handed (ChatRoot `doLoadOlder`), then says (use-session-source-message `land`).
    store.chatState.transcript.history.prepend(page);
    // The page alone is solid-js state the readers do not hear: before the store was told, the edited files missed it.
    expect(told).toEqual([]);
    store.olderTurnsShown();
    expect(told.at(-1)?.slice(0, page.length)).toEqual(ids(page));
    stop();
    store.dispose();
  });

  it('returns only the turns opened in the side chat; the replayed context stays held but is not handed out', async () => {
    const { store, internals, rt } = pagedSideChat(0);
    internals._olderCursor = 9;
    // Replayed into the fork: no `startedAt`.
    const replayed = { ...turn('ctx', 3), startedAt: undefined } as TranscriptTurn;
    rt.getHistory.mockResolvedValueOnce({ success: true, data: { ...rt.page(undefined, 100), turns: [replayed, turn('own', 4)], nextCursor: null } });
    expect(ids(await store.loadOlderHistory())).toEqual(['own']);
    expect(ids(internals._olderHistoryTurns)).toEqual(['ctx', 'own']);
    store.dispose();
  });

  it('one page at a time: a call while a read is in flight returns nothing and reads nothing', async () => {
    const { store, rt } = pagedSideChat(250);
    let release!: () => void;
    rt.getHistory.mockImplementationOnce(async (before, limit) => {
      await new Promise<void>((resolve) => { release = resolve; });
      return { success: true as const, data: rt.page(before, limit) };
    });
    const first = store.loadOlderHistory();
    expect(await store.loadOlderHistory()).toEqual([]);
    expect(rt.getHistory).toHaveBeenCalledTimes(1);
    release();
    expect(await first).toHaveLength(100);
    expect(await store.loadOlderHistory(), 'the next call reads again').toHaveLength(50);
    store.dispose();
  });

  it('a read that fails is not an error: nothing comes back, the cursor stays, a line is logged, the next call reads again', async () => {
    const { store, internals, rt } = pagedSideChat(250);
    const warn = vi.spyOn(log, 'warn');
    const error = new Error('link down');
    rt.getHistory.mockRejectedValueOnce(error);
    expect(await store.loadOlderHistory()).toEqual([]);
    expect(internals._olderCursor).toBe(150);
    expect(warn).toHaveBeenCalledWith('failed to load older session history', { sessionId: store.sessionId, error });

    rt.getHistory.mockResolvedValueOnce({ success: false, error: { type: 'unknown', message: 'no' } } as never);
    expect(await store.loadOlderHistory()).toEqual([]);
    expect(internals._olderCursor).toBe(150);
    expect(internals._olderHistoryTurns).toEqual([]);

    expect(await store.loadOlderHistory()).toHaveLength(100);
    expect(internals._olderCursor).toBe(50);
    store.dispose();
  });

  it('without a session, or once disposed, nothing is read', async () => {
    const { store, internals, rt } = pagedSideChat(250);
    internals.session = null;
    expect(await store.loadOlderHistory()).toEqual([]);
    expect(internals._olderCursor).toBe(150);
    internals.session = rt.session;
    store.dispose();
    expect(await store.loadOlderHistory()).toEqual([]);
    expect(rt.getHistory).not.toHaveBeenCalled();
  });

  it('a page that comes back after the store was disposed is dropped', async () => {
    const { store, internals, rt } = pagedSideChat(250);
    let release!: () => void;
    rt.getHistory.mockImplementationOnce(async (before, limit) => {
      await new Promise<void>((resolve) => { release = resolve; });
      return { success: true as const, data: rt.page(before, limit) };
    });
    const pending = store.loadOlderHistory();
    store.dispose();
    release();
    expect(await pending).toEqual([]);
    expect(internals._olderCursor).toBe(150);
  });
});

describe('paging the host timeline', () => {
  it('retries the first transient top-edge failure once without a second scroll', async () => {
    const { store, internals } = makeStore();
    const page = [turn('t0', 0)];
    const older = vi.fn(async () => page).mockRejectedValueOnce({ code: 'timeout' });
    internals._history = { hasOlder: true, older, close() {} };
    vi.useFakeTimers();
    try {
      const pending = store.loadOlderHistory();
      await vi.advanceTimersByTimeAsync(599);
      expect(await store.loadOlderHistory()).toEqual([]);
      expect(older).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toBe(page);
      expect(older).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      store.dispose();
    }
  });

  it.each(['permanent', 'target', 'disposed', 'reset', 'released', 'exhausted', 'persistent'])(
    'does not spin or retry past the original page: %s', async (reason) => {
      const { store, internals } = makeStore();
      const older = vi.fn().mockRejectedValue({ code: reason === 'permanent' ? 'unsupported' : 'timeout' });
      const feed = { hasOlder: true, older, close() {} };
      internals._history = feed;
      vi.useFakeTimers();
      try {
        const pending = store.loadOlderHistory(reason === 'target' ? 'far-message' : undefined);
        await vi.advanceTimersByTimeAsync(1);
        if (reason === 'disposed') store.dispose();
        if (reason === 'reset') internals._resetHistoryState();
        if (reason === 'released') internals._transcriptReleased = true;
        if (reason === 'exhausted') feed.hasOlder = false;
        await vi.advanceTimersByTimeAsync(10_000);
        expect(await pending).toEqual([]);
        expect(older).toHaveBeenCalledTimes(reason === 'persistent' ? 2 : 1);
      } finally {
        vi.useRealTimers();
        if (reason !== 'disposed') store.dispose();
      }
    },
  );

  it('the timeline pages itself: the store hands its page through and keeps nothing', async () => {
    const { store, internals } = makeStore();
    const page = [turn('t0', 0), turn('t1', 1)];
    const older = vi.fn(async () => page);
    internals._history = { hasOlder: true, older, close() {} };
    const epoch = store.historyEpoch;
    expect(await store.loadOlderHistory()).toBe(page);
    expect(older).toHaveBeenCalledTimes(1);
    expect(internals._olderHistoryTurns).toEqual([]);
    expect(store.historyEpoch).toBe(epoch);
    store.dispose();
  });
});

const readyState = {
  lifecycle: 'ready', activeTurnId: null, pendingPermissions: [], lastStopReason: null, lastTurnOutcome: 'none',
  queuedPrompts: [], backgroundAgentCount: 0, isGenerating: false, canSubmit: true, canCancel: false, failure: null,
};

function liveSession() {
  const disposed = { value: false };
  const session = {
    agents: replica([] as unknown[]),
    sessionState: replica<Record<string, unknown>>(readyState),
    activeTurn: replica(null),
    plan: replica(null),
    draft: replica<{ rev: number; text: string } | null>(null),
    terminals: replica([] as unknown[]),
    config: replica({}),
    canSyncDraft: () => true,
    onDraftSyncReady: () => () => {},
    draftConnectionGeneration: 0,
    sendPrompt: vi.fn().mockResolvedValue({ success: true, data: undefined }),
    setPromptDraft: vi.fn().mockResolvedValue({ success: true, data: undefined }),
    dispose: () => { disposed.value = true; },
  };
  return { session, disposed };
}

/** A store attached to a live session; an open, if asked for, only records that it is in flight. */
function attachedStore() {
  const { store, internals } = makeStore();
  const boot = vi.spyOn(internals, '_runBootstrap').mockImplementation(async () => {
    runInAction(() => { internals._bootstrapsInFlight += 1; });
  });
  const { session, disposed } = liveSession();
  runInAction(() => {
    internals._bootstrapped = true;
    store.historyLoading = false;
    store.session = session as unknown as Store['session'];
    internals._subscribeLiveSession(session);
  });
  return { store, internals, session, disposed, boot };
}

it.each(['reconnect', 'reattach'])('an empty %s seed is not a user clearing an acknowledged draft', kind => {
  const { store, session, internals } = attachedStore();
  try {
    store.setDraftText('not sent');
    session.draft.push({ rev: 10, text: 'not sent' });
    const next = kind === 'reattach' ? liveSession().session : session;
    if (next === session) session.draft.push(null, { kind: 'seed' });
    else internals._mountBootstrapSession(next);
    expect(store.draftText).toBe('not sent');
    next.draft.push(null);
    expect(store.draftText).toBe('');
  } finally {
    store.dispose();
  }
});

type Live = ReturnType<typeof liveSession>['session'];
// A replica refused for good (#7327) also reads the timeline again, as reopening a stopped session does: a new start.
describe.each([
  ['the host closed it', (session: Live) => session.sessionState.push({ ...readyState, lifecycle: 'closed', canSubmit: false }), 0],
  ['its replica is gone', (session: Live) => session.sessionState.gone(), 1],
])('when %s', (_name, end, restarts) => {
  it('the handle leaves the store but is kept, the record stays, the stored queue is read; nothing restarts', async () => {
    const { store, session, disposed, boot } = attachedStore();
    const epoch = store.historyEpoch;
    expect(session.sessionState.listenerCount()).toBeGreaterThan(1);

    end(session);

    expect(store.session).toBeNull();
    expect(disposed.value, 'kept to follow the session when it comes back').toBe(false);
    expect(session.sessionState.listenerCount(), 'only the wait for it to come back').toBe(1);
    expect(store.loadError).toBeNull();
    expect(store.historyEpoch).toBe(epoch + restarts);
    expect(boot).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(storedQueue).toHaveBeenCalledWith({ sessionId: store.runtimeSessionId }));
    await vi.waitFor(() => expect(store.historyLoading).toBe(false));
    store.dispose();
  });

  it('it re-attaches once the session is ready again, through the kept handle', () => {
    const { store, session, boot } = attachedStore();
    end(session);
    session.sessionState.push({ ...readyState, lifecycle: 'starting' });
    expect(boot, 'not while it is still starting').not.toHaveBeenCalled();
    session.sessionState.push(readyState);
    expect(boot).toHaveBeenCalledWith({ attachOnly: true });
    store.dispose();
  });

  it('a late ending of a handle the store no longer holds changes nothing', () => {
    const { store, session } = attachedStore();
    const { session: replacement } = liveSession();
    runInAction(() => { store.session = replacement as unknown as Store['session']; });
    end(session);
    expect(store.session).toBe(replacement);
    store.dispose();
  });
});
