// @vitest-environment jsdom
/**
 * #980 打开会话不叫醒 agent(behavior session-page「打开会话不叫醒 agent」,owner 2026-10-30)。
 *
 * ## 修之前是什么样
 *
 * 「打开」= `_runBootstrap()` = 起引擎:点开、切到、重启后摆回来,
 * 每一条都把它的 agent 起一遍。重启后摆回 9 条,9 个 agent 一起起,一起卡了约 7 分钟。
 *
 * ## 现在的合同
 *
 * 打开只画对话:库里那份当场上屏;问运行时会话表它在不在跑 —— 在跑就只挂上,没在跑就停着
 * (输入框照常能用,下一句经 custody 交给宿主,由宿主起它);宿主把它拉起来,起完就挂上。
 * 新建会话带着第一句的照旧当场请宿主起(lifeStart)。agent 自己的记录里有、库里没有的几轮请主进程补,补进了就地重读,补不了不吭声。
 *
 * ## 判据能判假吗
 *
 * 能:把 `bootstrap()` 里的 `this._open()` 换回 `this._runBootstrap()`(修之前的样子),第一条用例当场红
 * (请宿主起了它:`lifeStart` 被调了)。
 */
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { observable, reaction, runInAction } from 'mobx';
import type { AgentState, QueuedPrompt, TranscriptTurn } from '@gugu/session-core/acp';
import type { Session } from '@shared/core/sessions/sessions';
import { state as inputState, changed as inputsChanged, EMPTY as NO_INPUTS } from '@/lib/outbox/kinds/sessionInput';
import { host as timeline, installAcpChatStoreHost, replica } from './acp-chat-store.test-host';
import { LOAD_RETRY_DELAYS_MS } from '@/components/session-watch/read-retry';
import { activeTurnWithInputs, withHeldDeliveries, withPageRows } from '@session-chat/state/pending-prompt';
import { sessionLifeView } from '../stores/session-life-views';
import { startPhase } from '@shared/core/sessions/session-life';

const records = vi.hoisted(() => new Map<string, Partial<Session>>());
/** Session page stores by id (only the sessions a case says are being created have one). */
const pages = vi.hoisted(() => new Map<string, { state: string; phase: string | null; bornHere: boolean; data: Partial<Session> }>());
const link = vi.hoisted(() => ({
  state: 'open' as 'open' | 'closed',
  /** The version another machine's host said when its link opened (`hello`); null: none said yet. */
  appVersion: null as string | null,
  reconnected: new Set<() => void>(),
}));
vi.mock('@renderer/lib/machine-clients', async (original) => ({
  ...(await original<typeof import('@renderer/lib/machine-clients')>()),
  machineClient: () => ({ hello: () => link.appVersion === null ? null : { appVersion: link.appVersion }, api: {
    invoke: (channel: string, ...args: unknown[]) => window.electronAPI!.invoke(channel, ...args),
    eventOn: (channel: string, listener: (data: unknown) => void) => window.electronAPI!.eventOn(channel, listener),
  } }),
  machineEventOn: (_machine: string, channel: string, listener: (data: unknown) => void) => window.electronAPI!.eventOn(channel, listener),
  machineLinkState: () => link.state,
  machineLinkHandingOff: () => false,
  onMachineReconnected: (_machine: string, listener: () => void) => {
    link.reconnected.add(listener);
    return () => link.reconnected.delete(listener);
  },
}));
vi.mock('../stores/session-registry', () => ({
  sessionRegistry: {
    get: (id: string) =>
      records.has(id) ? { sessions: new Map([[id, { data: records.get(id) }]]) } : undefined,
  },
}));
vi.mock('../stores/session-selectors', async (original) => ({
  ...(await original<typeof import('../stores/session-selectors')>()),
  getSessionPageStore: (_projectId: string, sessionId: string) => pages.get(sessionId),
}));
// session-selectors reads the registry through page-sessions-lookup: route it to the stand-in above, as its import did.
vi.mock('@renderer/features/sessions/stores/page-sessions-lookup', async () => {
  const { sessionRegistry } = await import('@renderer/features/sessions/stores/session-registry');
  return { bindPageSessionsLookup: () => {}, lookupPageSessions: (sessionId: string) => sessionRegistry.get(sessionId) };
});

/**
 * The stand-in host here draws no message it holds in its timeline (no inserts, #5882), so on this computer too the page
 * draws its rows (`hostRowPrompts`); `inserts.local` says this computer's host draws them, as a real one does.
 */
const inserts = vi.hoisted(() => ({ local: false }));
vi.mock('@/lib/agents/hostEmitsInserts', async (original) => {
  const real = await original<typeof import('@/lib/agents/hostEmitsInserts')>();
  return { hostEmitsInserts: (...args: Parameters<typeof real.hostEmitsInserts>) => 'local' in args[1] && !inserts.local ? false : real.hostEmitsInserts(...args) };
});

const runtime = vi.hoisted(() => ({
  getStoredQueue: vi.fn(async (..._args: unknown[]) => [] as unknown[]),
}));

const custody = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => {}));
vi.mock('./queue-native-input', () => ({ sendThroughCustody: custody, canQueueNativeInput: () => false }));

/** session-life 的桩:`lifeStart` 记下,LifeView 由用例推(`life.settle`)。 */
const life = vi.hoisted(() => ({
  reads: 0,
  start: vi.fn(async (_sessionId: string) => {}),
  discard: vi.fn(async (_sessionId: string, _messageId: string) => {}),
  stop: vi.fn(async (_sessionId: string) => {}),
  fork: vi.fn(async (_fork: unknown) => {}),
  end: vi.fn(async (_forkId: string) => {}),
  settle: (_sessionId: string, _kind: 'ready' | 'failed', _failure?: Failure) => {},
  /** The host's view while it starts the session, with its custody rows. */
  pend: (_sessionId: string, _kind: 'starting' | 'ready' | 'failed' | 'dormant' | 'stopping', _items: PendingRow[], _hold?: string | null, _failure?: Failure) => {},
  /** Sessions whose view the page asked for (the real mirror reads the host on the first ask). */
  viewed: new Set<string>(),
}));
type Failure = { at: string; message: string; cause: { name: string; message: string; data?: string } };
type PendingRow = { seq: number; messageId: string; preview: string; text: string; kind: 'ordinary'; sentAt?: number; discardable?: boolean; held?: true; state: 'queued' | 'dispatching' | 'accepted' | 'failed' | 'unknown'; failure: string | null };
vi.mock('../stores/session-life-views', async () => {
  const { observable, runInAction } = await import('mobx');
  type View = { kind: string; hold: string | null; version: number; failure: Failure | null; resumes: boolean; pending: { items: PendingRow[]; count: number } };
  const views = observable.map<string, View>();
  // The host's own rule: a start continues the engine's session it already has or forks (session-pending), and a side
  // chat's fork entry always continues its parent's (session-life-forks).
  const resumes = (sessionId: string) => !!(records.get(sessionId)?.providerSessionId || records.get(sessionId)?.forkFromProviderSessionId)
    || life.fork.mock.calls.some(([fork]) => (fork as { forkId: string }).forkId === sessionId);
  life.settle = (sessionId, kind, failure) => runInAction(() =>
    views.set(sessionId, { kind, hold: null, version: (views.get(sessionId)?.version ?? 0) + 1, failure: failure ?? null, resumes: resumes(sessionId), pending: { items: [], count: 0 } } as View));
  life.pend = (sessionId, kind, items, hold = null, failure) => runInAction(() =>
    views.set(sessionId, { kind, hold, version: (views.get(sessionId)?.version ?? 0) + 1, failure: failure ?? null, resumes: resumes(sessionId), pending: { items, count: items.filter(row => row.state === 'queued' || row.state === 'dispatching').length } } as View));
  return {
    sessionLifeView: (sessionId: string) => { life.viewed.add(sessionId); return views.get(sessionId) ?? null; },
    readSessionLife: async (sessionId: string) => {
      life.reads++;
      if (!views.has(sessionId)) runInAction(() => views.set(sessionId, { kind: 'dormant', hold: null, version: 0, failure: null, resumes: resumes(sessionId), pending: { items: [], count: 0 } } as View));
      return views.get(sessionId)!;
    },
    // One link here: versions compare as they are (session-life-views compares them within a link epoch).
    lifeNewer: (view: View, than: View | null) => than === null || view.version > than.version,
    lifeSettledAfter: async (sessionId: string, before: View) => {
      const { when } = await import('mobx');
      const settled = (view: View | undefined) => !!view && view.kind !== 'starting' && view.kind !== 'stopping' && view.version > before.version;
      await when(() => settled(views.get(sessionId)));
      return views.get(sessionId)!;
    },
    startSessionLife: (sessionId: string) => life.start(sessionId),
    discardSessionLifeRow: (sessionId: string, messageId: string) => life.discard(sessionId, messageId),
    stopSessionLife: (sessionId: string) => life.stop(sessionId),
    forkSessionLife: (fork: unknown) => life.fork(fork),
    endSessionLife: (forkId: string) => life.end(forkId),
  };
});
vi.mock('@renderer/lib/acp/runtime-client', () => ({
  getAcpRuntimeClient: async () => runtime,
}));

/** 运行时会话表的桩:每条会话一格 phase,`set` = 表变了一下(订着的都响)。 */
const running = vi.hoisted(() => {
  type Watcher = { sessionId: string; onChange(): void; onGone(): void };
  const phases = new Map<string, 'stopped' | 'starting' | 'running'>();
  const watchers = new Set<Watcher>();
  return {
    phases,
    watchers,
    /** null = 读不到会话表(运行时连不上)。 */
    failWith: null as Error | null,
    watchCalls: 0,
    set(sessionId: string, phase: 'stopped' | 'starting' | 'running') {
      phases.set(sessionId, phase);
      for (const watcher of [...watchers]) watcher.onChange();
    },
  };
});
vi.mock('@renderer/lib/acp/running-sessions', () => ({
  watchRunningSession: async (sessionId: string, handlers: { onChange(): void; onGone(): void }) => {
    running.watchCalls += 1;
    if (running.failWith) throw running.failWith;
    const watcher = { sessionId, ...handlers };
    running.watchers.add(watcher);
    return {
      phase: () => running.phases.get(sessionId) ?? 'stopped',
      dispose: () => running.watchers.delete(watcher),
    };
  },
}));

const attachment = vi.hoisted(() => ({ wait: null as Promise<void> | null, calls: vi.fn() }));
vi.mock('@renderer/lib/acp/acp-session-attachment', () => ({
  attachAcpSessionWhenReady: async (id: string, signal: AbortSignal, options: { transcript: boolean }) => {
    attachment.calls(id);
    await attachment.wait;
    signal.throwIfAborted();
    return (await import('@renderer/lib/acp/acp-live-session')).AcpLiveSession.create(id, options);
  },
}));

const create = vi.hoisted(() => vi.fn<(sessionId: string) => Promise<unknown>>());
vi.mock('@renderer/lib/acp/acp-live-session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@renderer/lib/acp/acp-live-session')>()),
  AcpLiveSession: { create: (sessionId: string) => create(sessionId) },
}));

const toasts = vi.hoisted(() => [] as unknown[]);
const sendNotices = vi.hoisted(() => new Map<string | number, string>());
vi.mock('sonner', () => {
  let sequence = 0;
  const show = (title: string, options?: { id?: string }) => {
    const id = options?.id ?? ++sequence;
    toasts.push({ title, ...options }); sendNotices.set(id, title); return id;
  };
  return { toast: Object.assign(show, { error: show, info: show, success: show, warning: show, dismiss: (id: string | number) => sendNotices.delete(id) }) };
});
vi.mock('@/lib/loading/LoadingIndicator', () => ({ LoadingIndicator: () => null }));
vi.mock('@renderer/lib/hooks/use-toast', async () => ({ toast: (await import('@/lib/notices')).notify }));

type StoredPage = { turns: TranscriptTurn[]; originTurnIds: string[]; nextCursor: number | null };
const host = {
  /** The session's timeline; each read takes the first page (the last one stays). */
  storedPages: [] as StoredPage[],
  storedReads: 0,
  storedFailure: null as Error | null,
  storedPending: null as Promise<StoredPage> | null,
};

installAcpChatStoreHost();
timeline.read = async () => {
  host.storedReads += 1;
  if (host.storedFailure) throw host.storedFailure;
  if (host.storedPending) return (await host.storedPending).turns;
  const page = host.storedPages.length > 1 ? host.storedPages.shift()! : host.storedPages[0];
  return page?.turns ?? [];
};
const { creationMessageId } = await import('@shared/core/sessions/session-life');
const { AcpChatStore } = await import('./acp-chat-store');
// app-state-ref is bound when app-state loads; this import loaded app-state only through modules that read the ref.
await import('@renderer/lib/stores/app-state');
const { MACHINE_LINK_GRACE_MS } = await import('./acp-chat-store');
const { machineRegistry } = await import('@renderer/lib/machine-routing');
type Store = InstanceType<typeof AcpChatStore>;

const turn = (id: string, seq: number): TranscriptTurn =>
  ({ id, seq, initiator: 'user', items: [{ kind: 'message', id: `${id}-m`, seq: 0, role: 'user', text: id }] }) as unknown as TranscriptTurn;
/** The turn that carries a sent message's own echo: its user message has that message's id. */
const echoOf = (id: string): TranscriptTurn =>
  ({ id: `${id}-turn`, seq: 0, initiator: 'user', startedAt: 5000, items: [{ kind: 'message', id, seq: 0, role: 'user', text: '说一句你好' }] }) as unknown as TranscriptTurn;
const page = (...turns: TranscriptTurn[]): StoredPage => ({ turns, originTurnIds: turns.map((t) => `origin-${t.id}`), nextCursor: null });


const readyState: { queuedPrompts: QueuedPrompt[]; [key: string]: unknown } = {
  lifecycle: 'ready',
  activeTurnId: null,
  pendingPermissions: [],
  lastStopReason: null,
  lastTurnOutcome: 'none',
  queuedPrompts: [],
  backgroundAgentCount: 0,
  isGenerating: false,
  canSubmit: true,
  canCancel: false,
  failure: null,
};

function liveSession() {
  return {
    agents: replica([] as unknown[]),
    sessionState: replica(readyState),
    activeTurn: replica(null),
    plan: replica(null),
    draft: replica(null),
    canSyncDraft: () => true,
    onDraftSyncReady: () => () => {},
    terminals: replica([] as unknown[]),
    config: replica({}),
    usage: replica(null),
    getHistory: async () => ({
      success: true as const,
      data: { turns: [], nextCursor: null, cursor: { epoch: 'e1', seq: 0 }, count: 0, reset: false },
    }),
    dispose: () => {},
  };
}

/** An observable page store stand-in: the chat store watches its state and phase. */
function observableStub<T extends object>(value: T): T {
  return observable(value);
}

let n = 0;
/** 一条已经开起来过的会话(有 provider 会话 id):打开它就是这一组要问的。 */
function storeFor(record: Partial<Session> = { providerId: 'claude', providerSessionId: 'prov-1' }) {
  n += 1;
  const store = new AcpChatStore(`conv-980-${n}`, 'proj-1');
  records.set(store.sessionId, record);
  return { store };
}

const committedIds = (store: Store) => store.chatState.transcript.state.committedTurns.map((t) => t.id);
/** The one copy that draws the next message: the sender's own, or its host row once the host holds it (never both). */
const drawnNext = (store: Store) => store.chatState.session.state.pendingPrompt ?? store.chatState.session.state.pendingMessages[0] ?? null;
/** Every copy of this message the transcript draws as still on its way. */
const drawnCopies = (store: Store, id: string) => [store.chatState.session.state.pendingPrompt, ...store.chatState.session.state.pendingMessages].filter(input => input?.id === id);
/** 停下了:时间线画完、问完会话表。 */
const parked = (store: Store) => vi.waitFor(() => {
  expect(store.historyLoading).toBe(false);
  expect(store.starting).toBe(false);
});

// @@@creation-before-the-host: a session this page created is drawn from the send, before the host has prepared it.
describe('a session this page created, before the host has prepared it', () => {
  const creating = (text = 'Build the release notes') => {
    const { store } = storeFor({ providerId: 'claude', firstUtterance: text, createdAt: '2026-12-05T10:00:00.000Z' });
    const data = records.get(store.sessionId)!;
    pages.set(store.sessionId, runInAction(() => observableStub({ state: 'unregistered', phase: 'creating', bornHere: true, data: { ...data, id: store.sessionId } })));
    return store;
  };

  it('binds an empty desktop agent without flashing a welcome or asking for a follow-up', async () => {
    const { store } = storeFor({ providerId: 'codex', startupOrigin: 'session-page' });
    try {
      host.storedPages = [page()];
      store.bootstrap();
      await parked(store);
      expect(store.isEmpty).toBe(true);
      expect(store.showWelcome).toBe(false);
      life.pend(store.sessionId, 'starting', []);
      expect(store.affordances.canCancel).toBe(true);
      expect(store.canStopFromComposer).toBe(false);
      expect(store.awaitingFirstMessage).toBe(true);
      expect(store.showWelcome).toBe(false);
      life.pend(store.sessionId, 'ready', []);
      expect(store.awaitingFirstMessage).toBe(true);
      expect(store.showWelcome).toBe(false);
      life.pend(store.sessionId, 'starting', [{ seq: 1, messageId: 'first', text: 'hello', preview: 'hello',
        kind: 'ordinary', state: 'dispatching', failure: null }]);
      expect(store.awaitingFirstMessage).toBe(false);
      expect(store.affordances.isWorking).toBe(true);
      expect(store.canStopFromComposer).toBe(true);
    } finally { store.dispose(); }
  });

  it.each(['empty', 'stand-in', 'other-id', 'held', 'finished', 'background', 'before-attach'] as const)(
    'keeps Stop only through this creation dispatch until the live turn takes over (%s)', async (mode) => {
      const store = creating();
      const live = liveSession();
      const id = mode === 'other-id' ? 'previous' : `${store.sessionId}:creation:0`;
      const row: PendingRow = { seq: 1, messageId: id, text: 'Build the release notes', preview: 'Build',
        kind: 'ordinary', state: 'dispatching', failure: null };
      const started = mode === 'empty' || mode === 'stand-in' || mode === 'before-attach';
      const standIn = { ...echoOf(id), id: `stand-in-${store.sessionId}`, outcome: { kind: 'done' as const } };
      host.storedPages = [mode === 'stand-in' ? page(standIn) : page()];
      try {
        create.mockResolvedValueOnce(live);
        if (mode !== 'before-attach') running.set(store.sessionId, 'running');
        store.bootstrap();
        runInAction(() => { const p = pages.get(store.sessionId)!; p.state = 'provisioned'; p.phase = null; });
        await vi.waitFor(() => expect(host.storedReads).toBe(1));
        if (mode !== 'before-attach') await vi.waitFor(() => expect(store.session).toBe(live));
        life.pend(store.sessionId, 'starting', [{ ...row, messageId: `${store.sessionId}:creation:0`, state: 'queued' }]);
        life.pend(store.sessionId, 'ready', [row]);
        expect(store.affordances.canCancel).toBe(true);
        if (mode === 'finished') live.sessionState.push({ ...readyState, lastTurnOutcome: 'stopped' });
        if (mode === 'background') live.sessionState.push({ ...readyState, isGenerating: true, backgroundAgentCount: 1 });
        // Real acceptance: the row disappears before this page sees the runtime's working snapshot.
        life.pend(store.sessionId, 'ready', [], mode === 'held' ? 'user-stop' : null);
        expect(store.affordances).toMatchObject({ isWorking: started, canCancel: started });
        if (!started) return;
        if (mode === 'before-attach') {
          store.stop();
          expect(life.stop).toHaveBeenCalledWith(store.sessionId);
          life.pend(store.sessionId, 'dormant', [], 'user-stop');
          expect(store.affordances.canCancel).toBe(false);
          return;
        }
        live.sessionState.push({ ...readyState, lifecycle: 'working', activeTurnId: 'first', isGenerating: true });
        expect(store.affordances.canCancel).toBe(true);
        live.sessionState.push({ ...readyState, lastTurnOutcome: 'stopped' });
        expect(store.affordances.canCancel).toBe(false);
        // The receipt can outlive a turn; a fresh ready snapshot must not revive it.
        live.sessionState.push(readyState);
        expect(store.affordances.canCancel).toBe(false);
        live.sessionState.push({ ...readyState, lifecycle: 'working', activeTurnId: 'second', isGenerating: true });
        expect(store.affordances.canCancel).toBe(true);
        live.sessionState.push({ ...readyState, lastTurnOutcome: 'errored' });
        expect(store.affordances.canCancel).toBe(false);
      } finally { store.dispose(); }
    },
  );

  it('draws its first message, starting, under the id the host will give it, and opens no timeline and no start', async () => {
    const store = creating();
    host.storedReads = 0; life.reads = 0; life.start.mockClear();
    store.bootstrap();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(store.chatState.session.state.pendingPrompt).toMatchObject({
      id: `${store.sessionId}:creation:0`, text: 'Build the release notes', starting: 'starting', held: true,
    });
    expect(host.storedReads).toBe(0);
    expect(life.reads).toBe(0);
    expect(life.start).not.toHaveBeenCalled();
    expect(life.viewed.has(store.sessionId)).toBe(false);
    store.dispose();
  });

  it('opens as any session once prepared, not at registration; the host\'s row takes the drawn message over by its id, drawn once', async () => {
    const store = creating();
    host.storedPages = [page()]; host.storedReads = 0; life.reads = 0; life.start.mockClear();
    store.bootstrap();
    // Registered, the host is still preparing it (its session is not mounted yet): still nothing is opened.
    runInAction(() => { const p = pages.get(store.sessionId)!; p.state = 'unprovisioned'; p.phase = 'provision'; });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(host.storedReads).toBe(0);
    expect(life.reads).toBe(0);
    expect(life.start).not.toHaveBeenCalled();
    expect(drawnNext(store)?.id).toBe(`${store.sessionId}:creation:0`);
    runInAction(() => { const p = pages.get(store.sessionId)!; p.state = 'provisioned'; p.phase = null; });
    await vi.waitFor(() => expect(host.storedReads).toBe(1));
    const id = `${store.sessionId}:creation:0`;
    life.pend(store.sessionId, 'starting', [{ seq: 1, messageId: id, preview: 'Build the release notes', text: 'Build the release notes', kind: 'ordinary', sentAt: Date.parse('2026-12-05T10:00:00.000Z'), state: 'queued', failure: null }]);
    await vi.waitFor(() => expect(drawnNext(store)?.id).toBe(id));
    expect(drawnCopies(store, id), 'its host row draws it now, and nothing else does').toHaveLength(1);
    store.dispose();
  });

  // gd#2304 — the drawn first message goes when the real one lands, by its id. It used to go only when a committed
  // turn was stamped at or after the drawn one's sentAt, so a turn that carries no startedAt (or an earlier one) left
  // both on screen: the same message drawn twice, for as long as 7 s on a real build.
  it('the drawn first message goes when the real one lands under its id, even with nothing to compare times against', async () => {
    const store = creating();
    const id = `${store.sessionId}:creation:0`;
    // The real message, already in history under the id the page drew — and no startedAt on its turn.
    const landed = { id: 'landed', seq: 0, initiator: 'user', items: [
      { kind: 'message', id, seq: 0, role: 'user', text: 'Build the release notes' },
    ] } as unknown as TranscriptTurn;
    host.storedPages = [page(landed)];
    store.bootstrap();
    expect(store.chatState.session.state.pendingPrompt?.id, 'drawn from the send').toBe(id);

    runInAction(() => { const p = pages.get(store.sessionId)!; p.state = 'unprovisioned'; p.phase = 'provision'; });
    runInAction(() => { const p = pages.get(store.sessionId)!; p.state = 'provisioned'; p.phase = null; });
    await vi.waitFor(() => expect(host.storedReads).toBe(1));
    // The host has nothing pending: its row was accepted and its turn is already the one in history.
    life.pend(store.sessionId, 'ready', []);

    await vi.waitFor(() => {
      expect(committedIds(store), 'the real turn is in history').toContain('landed');
      expect(store.chatState.session.state.pendingPrompt, 'and the drawn one is gone, so it is drawn once').toBeNull();
    });
    store.dispose();
  });

  // gd#2304 — the runtime's own queue carries the first message under its own client id. The page already draws that
  // message as the creation turn, so unless the two are reconciled the same words are drawn twice: measured on a real
  // build, 5 creations in 16 showed it, for 14 ms to 7.3 s.
  it('the first message is drawn once even when the runtime queues it under a client id of its own', async () => {
    const store = creating();
    const id = `${store.sessionId}:creation:0`;
    const live = liveSession();
    create.mockImplementationOnce(async () => live);
    host.storedPages = [page()];
    store.bootstrap();
    expect(store.chatState.session.state.pendingPrompt?.id, 'drawn from the send').toBe(id);

    runInAction(() => { const p = pages.get(store.sessionId)!; p.state = 'unprovisioned'; p.phase = 'provision'; });
    runInAction(() => { const p = pages.get(store.sessionId)!; p.state = 'provisioned'; p.phase = null; });
    await vi.waitFor(() => expect(host.storedReads).toBe(1));

    // The runtime reports the same words still queued, under an id it minted itself.
    live.sessionState.push({ ...readyState, queuedPrompts: [
      { id: 'runtime-queued', text: 'Build the release notes', clientMessageId: 'client-of-its-own',
        createdAt: Date.parse('2026-12-05T10:00:00.000Z'), updatedAt: Date.parse('2026-12-05T10:00:00.000Z') },
    ] });
    life.pend(store.sessionId, 'starting', []);

    await vi.waitFor(() => {
      const session = store.chatState.session.state;
      const drawn = [...(session.pendingPrompt ? [session.pendingPrompt] : []), ...session.pendingMessages]
        .filter(row => row.text === 'Build the release notes');
      expect(drawn.map(row => row.id), 'the first message is drawn once, not once per source').toHaveLength(1);
    });
    store.dispose();
  });

  // gd#2304 — while the agent starts, the host holds the first message as an accepted row and the page is still
  // drawing it as the creation turn. On a real build the two were drawn together for as long as the start took:
  // 14 ms with a warm engine, 7.3 s with a cold one (5 creations in 16).
  it('the first message is drawn once while the agent starts, with the host holding it as accepted', async () => {
    const store = creating();
    const id = `${store.sessionId}:creation:0`;
    host.storedPages = [page()];
    store.bootstrap();
    expect(store.chatState.session.state.pendingPrompt?.id, 'drawn from the send').toBe(id);

    runInAction(() => { const p = pages.get(store.sessionId)!; p.state = 'unprovisioned'; p.phase = 'provision'; });
    runInAction(() => { const p = pages.get(store.sessionId)!; p.state = 'provisioned'; p.phase = null; });
    await vi.waitFor(() => expect(host.storedReads).toBe(1));

    // The host has taken it and is starting the agent: its row is accepted, and no turn exists yet.
    life.pend(store.sessionId, 'starting', [{ seq: 1, messageId: id, preview: 'Build the release notes',
      text: 'Build the release notes', kind: 'ordinary', sentAt: Date.parse('2026-12-05T10:00:00.000Z'),
      state: 'accepted', failure: null }]);

    // Taken: on a host that draws it in its timeline that insert is its one unit; on one that does not (this stand-in),
    // nothing until its record has it (@@@host-emits-inserts). Never a page copy beside either.
    await vi.waitFor(() => {
      const session = store.chatState.session.state;
      const drawn = [...(session.pendingPrompt ? [session.pendingPrompt] : []), ...session.pendingMessages]
        .filter(row => row.text === 'Build the release notes');
      expect(drawn.map(row => row.id), 'no page copy of a row the host took').toEqual([]);
    });
    store.dispose();
  });

  // gd#2304 — a session with no record yet is served by the stand-in timeline (#6264), whose transcript carries this
  // same first message under an id of its own (`stand-in-<sessionId>-user`). The page draws the first message too, as
  // the creation turn. Unless the two are recognised as one message it is drawn twice — on a real build for as long as
  // the agent took to start, up to 7.3 s.
  it('the stand-in timeline\'s copy of the first message is the same message, not a second one', async () => {
    const store = creating();
    const text = 'Build the release notes';
    // The stand-in names this message with the shared helper, as the host's row and the drawn turn do; before that it
    // minted `stand-in-<sessionId>-user` of its own and the same words were drawn twice.
    const standInTurn = { id: `stand-in-${store.sessionId}`, seq: 0, initiator: 'user', outcome: { kind: 'done' }, items: [
      { kind: 'message', id: creationMessageId({ id: store.sessionId, initialMessageId: undefined }, 0), seq: 0, role: 'user', text },
    ] } as unknown as TranscriptTurn;
    host.storedPages = [page(standInTurn)];
    store.bootstrap();
    expect(store.chatState.session.state.pendingPrompt?.text, 'drawn from the send').toBe(text);

    runInAction(() => { const p = pages.get(store.sessionId)!; p.state = 'unprovisioned'; p.phase = 'provision'; });
    runInAction(() => { const p = pages.get(store.sessionId)!; p.state = 'provisioned'; p.phase = null; });
    await vi.waitFor(() => expect(host.storedReads).toBe(1));
    // While the agent starts the host holds the first message as its own pending row, so the page keeps drawing the
    // creation turn — and the stand-in transcript above carries the same words under an id of its own.
    life.pend(store.sessionId, 'starting', [{ seq: 1, messageId: `${store.sessionId}:creation:0`, preview: text,
      text, kind: 'ordinary', sentAt: Date.parse('2026-12-05T10:00:00.000Z'), state: 'queued', failure: null }]);

    await new Promise(resolve => setTimeout(resolve, 60));
    // Counted as the conversation draws it, ❌ as the store holds it: the host's row stays in state while the host holds
    // it, so its receipt can be drawn on the message, and the view is what must show one bubble. So this composes the
    // turns exactly as ChatRoot does (`withHeldDeliveries`, `withPageRows`, then the rows still waiting on top) and counts the user
    // messages the reader would see.
    const session = store.chatState.session.state;
    const transcript = store.chatState.transcript.state;
    const projected = withPageRows(withHeldDeliveries(transcript.committedTurns, transcript.activeTurnSnapshot), session.pendingMessages);
    const drawnTurn = activeTurnWithInputs(projected.active, session.pendingPrompt, projected.waiting, transcript.committedTurns);
    const says = (turn: TranscriptTurn | null) => (turn?.items ?? [])
      .filter(item => item.kind === 'message' && item.role === 'user' && item.text === text).length;
    const inTurns = projected.committed.reduce((count, turn) => count + says(turn), 0);
    const onTop = says(drawnTurn);
    expect(inTurns + onTop,
      `the first message is drawn once, not once per id (history ${inTurns}, drawn on top ${onTop})`).toBe(1);
    store.dispose();
  });

  it('a creation or a preparation that fails opens nothing; a preparation retried opens once prepared', async () => {
    const store = creating();
    host.storedReads = 0;
    store.bootstrap();
    runInAction(() => { pages.get(store.sessionId)!.phase = 'create-error'; });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(host.storedReads).toBe(0);
    store.dispose();

    const prepared = creating();
    prepared.bootstrap();
    host.storedPages = [page()];
    runInAction(() => { const p = pages.get(prepared.sessionId)!; p.state = 'unprovisioned'; p.phase = 'provision-error'; });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(host.storedReads).toBe(0);
    // Its retry prepares it: then it opens.
    runInAction(() => { const p = pages.get(prepared.sessionId)!; p.phase = 'provision'; });
    runInAction(() => { const p = pages.get(prepared.sessionId)!; p.state = 'provisioned'; p.phase = null; });
    await vi.waitFor(() => expect(host.storedReads).toBe(1));
    prepared.dispose();
  });
});

describe('sender custody uses the ordinary transcript row', () => {
  it('attaches the Codex live client while its record is not written yet', async () => {
    const { store } = storeFor({ providerId: 'codex', providerSessionId: 'codex-new' });
    host.storedPages = [page()];
    create.mockImplementationOnce(async () => liveSession());
    await (store as unknown as { _runBootstrapInner(options: { attachOnly: true }): Promise<void> })._runBootstrapInner({ attachOnly: true });
    expect(host.storedReads).toBe(1);
    expect(store.session).not.toBeNull();
    expect(create).toHaveBeenCalledWith(store.runtimeSessionId);
    store.dispose();
  });
  it('keeps the normal first page to one history request without a fresh lifecycle read', async () => {
    const { store } = storeFor();
    host.storedPages = [{ turns: [turn('normal', 1)], originTurnIds: ['normal'], nextCursor: 1 }];
    life.reads = 0;
    store.bootstrap();
    await parked(store);
    expect(host.storedReads).toBe(1);
    expect(life.reads).toBe(0);
    expect(store.chatState.session.state.pendingMessages).toEqual([]);
  });

  it('uses restoring while an ordinary input is still sending into a resumed session', async () => {
    const { store } = storeFor({ providerId: 'claude', providerSessionId: 'prov-existing' });
    store.bootstrap();
    await parked(store);
    Object.assign(inputState(), { accountId: 'test-owner', valid: () => true, rows: [{ id: 'restoring-send',
      sessionId: store.runtimeSessionId, accountId: 'test-owner', deviceId: null, text: 'hello', createdAt: 5000, queued: false }] });
    inputsChanged();
    life.pend(store.sessionId, 'starting', []);
    expect(store.chatState.session.state.pendingPrompt).toMatchObject({ id: 'restoring-send', starting: 'restoring', delivery: { state: 'sending' } });
  });

  it('shows an unacknowledged input before a host lifecycle row exists, then keeps its accepted projection', async () => {
    // A host that draws the messages it holds: the sender's copy holds the place until the host names it.
    inserts.local = true;
    onTestFinished(() => { inserts.local = false; });
    const { store } = storeFor();
    store.bootstrap();
    await parked(store);
    life.pend(store.sessionId, 'dormant', [], 'user-stop');
    Object.assign(inputState(), { accountId: 'test-owner', valid: () => true, rows: [{ id: 'sender-input',
      sessionId: store.runtimeSessionId, accountId: 'test-owner', deviceId: null, text: 'hello', createdAt: 5000,
      queued: false }] });
    inputsChanged();
    expect(drawnNext(store)).toMatchObject({ id: 'sender-input', delivery: { state: 'sending' } });
    const revision = store.transcriptRevision;
    inputsChanged();
    expect(store.transcriptRevision).toBe(revision);
    inputState().rows = [];
    inputsChanged();
    // Its sender let it go (the host acknowledged it), its host row is not seen yet: the copy holds its place, receiving.
    expect(drawnNext(store)).toMatchObject({ id: 'sender-input', held: true, delivery: { state: 'receiving' } });
    store.chatState.transcript.history.seed([...store.chatState.transcript.state.committedTurns, turn('extra-history', 2)]);
    runInAction(() => { store.transcriptRevision++; });
    expect(drawnNext(store)?.id).toBe('sender-input');
    // The runtime stamps the input's own id on its echo (`createSubmittedPromptMessage`); its words never name it.
    const echo = { ...turn('echo', 3), startedAt: 5001,
      items: [{ kind: 'message' as const, id: 'native-user', seq: 0, role: 'user' as const, text: 'hello', _meta: { guguClientMessageId: 'sender-input' } }] };
    store.chatState.transcript.activeTurn.set(echo);
    runInAction(() => { store.transcriptRevision++; });
    inputsChanged();
    await vi.waitFor(() => expect(drawnNext(store)).toBeNull());
    store.dispose();
  });

  it('keeps its affordances through transcript syncs that change none of them: the composer does not redraw per streamed chunk', async () => {
    const { store } = storeFor();
    store.bootstrap();
    await parked(store);
    let told = 0;
    const stop = reaction(() => store.affordances, () => { told++; });
    // Read while observed: an unobserved computed is computed again on every read.
    const before = store.affordances;
    // What an agent's reply streaming in does to the store: a transcript sync per chunk (`_syncMessageCount`).
    for (let chunk = 0; chunk < 5; chunk++) runInAction(() => { store.transcriptRevision++; });
    expect(told).toBe(0);
    expect(store.affordances).toBe(before);
    stop();
    store.dispose();
  });

  it('tells its finished turns only when one of them changed, not per transcript sync', async () => {
    const { store } = storeFor();
    store.bootstrap();
    await parked(store);
    let told = 0;
    const stop = reaction(() => store.committedTurns, () => { told++; });
    for (let chunk = 0; chunk < 5; chunk++) runInAction(() => { store.transcriptRevision++; });
    expect(told).toBe(0);
    store.chatState.transcript.history.seed([...store.chatState.transcript.state.committedTurns, turn('finished', 9)]);
    runInAction(() => { store.transcriptRevision++; });
    expect(told).toBe(1);
    stop();
    store.dispose();
  });

  it('an upload holds the transcript slot; later ordinary and manual inputs each wait visibly once', async () => {
    const { store } = storeFor();
    store.bootstrap();
    await parked(store);
    const first = { id: 'upload', sessionId: store.runtimeSessionId, accountId: 'test-owner', deviceId: null, text: 'large', createdAt: 5000, queued: false };
    const a = { ...first, id: 'a', text: 'later', steerIfBusy: true as const };
    const b = { ...a, id: 'b', text: '[brief.txt](gugu-file://83f78a54-dd2e-464e-a3f2-63830653f64c)' };
    const c = { ...first, id: 'c', text: 'manual', queued: true };
    Object.assign(inputState(), { accountId: 'test-owner', valid: () => true, rows: [first, a, b, c] });
    inputsChanged();
    expect(drawnNext(store)?.id).toBe(first.id);
    expect(store.chatState.session.state.pendingMessages.map(p => p.id)).toEqual(['a', 'b']);
    expect(store.queuedPrompts.map(p => [p.id, p.locked])).toEqual([['c', true]]);
    inputState().rows = [{ ...first, admission: 'rejected', failure: { code: 'send-failed', message: 'refused' } }, a, b, c];
    inputsChanged();
    expect(drawnNext(store)?.id).toBe(a.id);
    expect(store.chatState.session.state.pendingMessages.map(p => p.id)).toEqual(['upload', 'b']);
    expect(store.queuedPrompts.map(p => p.id)).toEqual(['c']);
    store.dispose();
  });

  it('keeps sender-owned input waiting in the same row: still sending (#4915), so new input queues behind it, but nothing runs to stop', async () => {
    const { store } = storeFor();
    store.bootstrap();
    await parked(store);
    Object.assign(inputState(), { accountId: 'test-owner', valid: () => true, rows: [{ id: 'failed-input',
      sessionId: store.runtimeSessionId, accountId: 'test-owner', deviceId: null, text: 'hello', createdAt: 5000,
      queued: false, failure: { code: 'send-failed', message: 'connection refused' } }] });
    inputsChanged();
    expect(store.chatState.session.state.pendingPrompt).toMatchObject({ id: 'failed-input', delivery: { state: 'waiting', retryable: false, error: 'connection refused' } });
    expect(store.affordances).toMatchObject({ isWorking: true, canCancel: false });
    store.dispose();
  });

  it('draws multiple rejected sender inputs once and removes a discarded row without starting the task', async () => {
    const { store } = storeFor();
    store.bootstrap();
    await parked(store);
    const a = { id: 'refused-a', sessionId: store.runtimeSessionId, accountId: 'test-owner', deviceId: null,
      text: 'first refused input', createdAt: 5000, queued: false, admission: 'rejected' as const,
      failure: { code: 'send-failed' as const, message: 'No access' } };
    const b = { ...a, id: 'refused-b', text: 'second refused input', createdAt: 5001 };
    Object.assign(inputState(), { accountId: 'test-owner', valid: () => true, rows: [a, b] });
    inputsChanged(); inputsChanged();
    expect(store.chatState.session.state.pendingPrompt).toBeNull();
    expect(store.chatState.session.state.pendingMessages).toMatchObject([
      { id: a.id, delivery: { state: 'failed', retryable: true } }, { id: b.id, delivery: { state: 'failed', retryable: true } },
    ]);
    expect(store.transcriptPendingId).toBeNull();
    expect(store.affordances.isWorking).toBe(false);
    expect(store.affordances.canCancel).toBe(false);
    store.beginMessageEdit(a.id);
    expect(store.messageEdit).toEqual({ itemId: a.id, text: a.text });
    store.cancelMessageEdit(a.id);
    inputState().rows = [b]; inputsChanged();
    expect(store.chatState.session.state.pendingMessages.map(input => input.id)).toEqual([b.id]);
    expect(life.start).not.toHaveBeenCalled();
    expect(custody).not.toHaveBeenCalled();
    store.dispose();
  });

  it('a first message its host refuses is drawn as failed, once, with its file and its resend, ❌ as still going', async () => {
    const { store } = storeFor();
    store.bootstrap();
    await parked(store);
    const text = 'Which products fall?\n\n[sales.csv](gugu-file://83f78a54-dd2e-464e-a3f2-63830653f64c)';
    runInAction(() => store.chatState.session.setPendingPrompt({ id: 'first', text: 'Which products fall?', sentAt: 5000, starting: 'starting', held: true }));
    Object.assign(inputState(), { accountId: 'test-owner', valid: () => true, rows: [{ id: 'first', sessionId: store.runtimeSessionId,
      accountId: 'test-owner', deviceId: null, text, createdAt: 5000, queued: false, admission: 'rejected', failure: { code: 'send-failed', message: 'refused' } }] });
    inputsChanged();
    expect(store.chatState.session.state.pendingPrompt).toBeNull();
    expect(store.chatState.session.state.pendingMessages).toMatchObject([{ id: 'first', text, delivery: { state: 'failed', retryable: true } }]);
    expect(store.affordances.isWorking).toBe(false);
    store.dispose();
  });

  it('a refused sender input or a settled, discardable host row can be let go; nothing else can', async () => {
    const { store } = storeFor();
    store.bootstrap();
    await parked(store);
    const refused = { id: 'refused-c', sessionId: store.runtimeSessionId, accountId: 'test-owner', deviceId: null,
      text: 'refused input', createdAt: 5000, queued: false, admission: 'rejected' as const,
      failure: { code: 'send-failed' as const, message: 'No access' } };
    const waiting = { ...refused, id: 'waiting-c', admission: undefined, failure: { code: 'send-failed' as const, message: 'connection refused' } };
    Object.assign(inputState(), { accountId: 'test-owner', valid: () => true, rows: [refused, waiting] });
    inputsChanged();
    expect(store.isRejectedInput(refused.id)).toBe(true);
    expect(store.canDiscardSend(refused.id)).toBe(true);
    expect(store.canDiscardSend(waiting.id)).toBe(false);
    expect(store.canDiscardSend('unknown')).toBe(false);
    const hostRow = (messageId: string, state: PendingRow['state'], discardable: boolean): PendingRow =>
      ({ seq: 1, messageId, preview: 'x', text: 'x', kind: 'ordinary', discardable, state, failure: state === 'failed' ? 'boom' : null });
    life.pend(store.runtimeSessionId, 'ready', [hostRow('host-failed', 'failed', true), hostRow('host-unknown', 'unknown', true),
      hostRow('host-kept', 'failed', false), hostRow('host-queued', 'queued', true)]);
    expect(store.canDiscardSend('host-failed')).toBe(true);
    expect(store.canDiscardSend('host-unknown')).toBe(true);
    expect(store.canDiscardSend('host-kept')).toBe(false);
    expect(store.canDiscardSend('host-queued')).toBe(false);
    store.dispose();
  });

  it.each([
    { senderRetained: true, machine: null }, { senderRetained: false, machine: null },
    { senderRetained: true, machine: 'startup-remote' }, { senderRetained: false, machine: 'startup-remote' },
  ])('startup recovery owns the action without overriding sender custody ($senderRetained, $machine)', async ({ senderRetained, machine }) => {
    const { store } = storeFor();
    if (machine) machineRegistry.register(machine, [store.runtimeSessionId]);
    store.bootstrap();
    await parked(store);
    const input = { id: 'startup-input', sessionId: store.runtimeSessionId, accountId: 'test-owner', deviceId: machine,
      text: 'recover this input once', createdAt: 5000, queued: false as const,
      failure: { code: 'send-failed' as const, message: 'connection refused' } };
    Object.assign(inputState(), { accountId: 'test-owner', valid: () => true, rows: [input] });
    inputsChanged();
    if (!senderRetained) { inputState().rows = []; inputsChanged(); }
    const pending: PendingRow = { seq: 1, messageId: input.id, preview: input.text, text: input.text,
      kind: 'ordinary', state: 'queued', failure: null, sentAt: 5000 };
    const failure: Failure = { at: 'process', message: 'Provider unavailable', cause: { name: 'Error', message: 'Provider unavailable' } };
    life.pend(store.sessionId, 'failed', [pending], 'start-failed', failure);
    expect(store.loadError?.message).toBe(failure.message);
    // The host holds it, so the page draws it once, waiting for the retry: the failed start is the session's, not the row's.
    expect(drawnCopies(store, input.id).map(copy => copy?.delivery?.state)).toEqual(['awaiting-choice']);
    expect(store.affordances.isWorking).toBe(false);

    // The task action starts the existing host row; it never resends the message.
    life.start.mockImplementationOnce(async () => { life.pend(store.sessionId, 'ready', [pending]); });
    create.mockImplementation(async () => liveSession());
    runInAction(() => store.retry());
    await vi.waitFor(() => expect(store.session).not.toBeNull());
    expect(life.start).toHaveBeenCalledExactlyOnceWith(store.runtimeSessionId);
    expect(custody).not.toHaveBeenCalled();
    inputState().rows = [];
    inputsChanged();
    const echo: TranscriptTurn = { id: 'recovered-turn', seq: 0, initiator: 'user', startedAt: 5000,
      items: [{ kind: 'message', id: input.id, seq: 0, role: 'user', text: input.text }] };
    runInAction(() => { store.chatState.transcript.history.seed([echo]); store.transcriptRevision++; });
    life.pend(store.sessionId, 'ready', [{ ...pending, state: 'accepted' }]);
    expect(store.loadError).toBeNull();
    expect(drawnNext(store)).toBeNull();
    expect(store.chatState.transcript.state.committedTurns.flatMap(turn => turn.items).filter(item => item.id === input.id)).toHaveLength(1);
    store.dispose();
    if (machine) machineRegistry.forgetMachine(machine);
  });

  it('queues a follow-up while an attached idle host has not yet echoed the first input', async () => {
    inserts.local = true;
    onTestFinished(() => { inserts.local = false; });
    const { store } = storeFor();
    create.mockImplementation(async () => liveSession());
    running.set(store.sessionId, 'running');
    life.settle(store.sessionId, 'ready');
    store.bootstrap();
    await vi.waitFor(() => expect(store.session).not.toBeNull());
    Object.assign(inputState(), { accountId: 'test-owner', valid: () => true, rows: [{ id: 'in-flight',
      sessionId: store.runtimeSessionId, accountId: 'test-owner', deviceId: null, text: 'hello', createdAt: 5000, queued: false }] });
    inputsChanged();
    expect(store.affordances.isWorking).toBe(true);
    inputState().rows = [];
    inputsChanged();
    expect(store.affordances.isWorking).toBe(true);
    store.dispose();
  });

  it('does not label a new unacknowledged input with a previous attempt failure', async () => {
    const { store } = storeFor();
    life.settle(store.sessionId, 'failed', { at: 'cli', message: 'Previous start failed', cause: { name: 'Error', message: 'Previous start failed' } });
    store.bootstrap();
    await parked(store);
    Object.assign(inputState(), { accountId: 'test-owner', valid: () => true, rows: [{ id: 'new-input',
      sessionId: store.runtimeSessionId, accountId: 'test-owner', deviceId: null, text: 'new attempt', createdAt: 5000, queued: false }] });
    inputsChanged();
    expect(store.chatState.session.state.pendingPrompt).toMatchObject({ id: 'new-input', delivery: { state: 'sending' } });
    store.dispose();
  });
});

beforeEach(() => {
  attachment.wait = null; attachment.calls.mockClear();
  Object.assign(inputState(), { accountId: null, rows: NO_INPUTS, valid: () => false });
  toasts.length = 0;
  sendNotices.clear();
  running.phases.clear();
  running.watchers.clear();
  running.failWith = null;
  running.watchCalls = 0;
  host.storedPages = [page(turn('s0', 0), turn('s1', 1))];
  host.storedReads = 0;
  timeline.reads.length = 0;
  host.storedFailure = null;
  host.storedPending = null;
  link.state = 'open';
  link.reconnected.clear();
  runtime.getStoredQueue.mockClear();
  custody.mockClear();
  life.start.mockClear();
  life.stop.mockClear();
  life.fork.mockClear();
  life.end.mockClear();
  create.mockReset().mockImplementation(() => new Promise(() => {}));
});

describe('#980 打开一条没在跑的会话', () => {
  it('shows loading for a persisted conversation while its history read is pending', async () => {
    const history = Promise.withResolvers<StoredPage>();
    host.storedPending = history.promise;
    const { store } = storeFor();
    store.bootstrap();
    expect(store.isEmpty).toBe(false);
    expect(store.showHistoryLoading).toBe(true);
    history.resolve(page(turn('loaded', 0)));
    await parked(store);
    expect(store.showHistoryLoading).toBe(false);
    expect(committedIds(store)).toEqual(['loaded']);
    store.dispose();
  });

  it('releasing the transcript drops what was parsed from it', async () => {
    const { store } = storeFor();
    store.bootstrap();
    await parked(store);
    const parse = store.chatState.parseCaches;
    const blocks = parse.parseBlocks('s0-m', 'a **parsed** reply');
    expect(parse.parseBlocks('s0-m', 'a **parsed** reply'), 'kept while the transcript is').toBe(blocks);
    store.chatState.scroll.set({ kind: 'anchor', itemId: 'former-running-turn:process:head', edge: 'top', offset: 0 });
    store.releaseTranscript();
    expect(store.chatState.scroll.get()).toEqual({ kind: 'tail' });
    expect(committedIds(store)).toEqual([]);
    expect(parse.parseBlocks('s0-m', 'a **parsed** reply'), 'parsed again: the old blocks were let go').not.toBe(blocks);
    store.dispose();
  });

  it('#2075 draws an old history when the host pushes its record, and attaches the live runtime it resumed', async () => {
    const { store } = storeFor({ providerId: 'codex', providerSessionId: 'native-old' });
    host.storedPages = [page()];
    store.bootstrap();
    await parked(store);
    expect(committedIds(store)).toEqual([]);
    create.mockResolvedValue(liveSession());
    running.set(store.sessionId, 'running');
    timeline.show([turn('s0', 0), turn('s1', 1)]);
    await vi.waitFor(() => expect(committedIds(store)).toEqual(['s0', 's1']));
    await vi.waitFor(() => expect(store.session).not.toBeNull());
    expect(store.loadError).toBeNull();
    expect(life.start).not.toHaveBeenCalled();
    store.dispose();
  });

  it.each([false, true])('a history read that keeps failing is tried again before it is shown, and retries without starting the agent (released=%s)', async (released) => {
    vi.useFakeTimers();
    const { store } = storeFor();
    try {
      if (released) {
        store.bootstrap();
        await vi.advanceTimersByTimeAsync(0);
        expect(committedIds(store)).toEqual(['s0', 's1']);
        store.releaseTranscript();
      }
      host.storedReads = 0;
      host.storedFailure = new Error('history read refused');
      store.bootstrap();
      await vi.advanceTimersByTimeAsync(0);
      expect(store.loadError).toBeNull();
      for (const delay of LOAD_RETRY_DELAYS_MS) await vi.advanceTimersByTimeAsync(delay);
      expect(host.storedReads).toBe(LOAD_RETRY_DELAYS_MS.length + 1);
      expect(store.loadError).toEqual({ kind: 'history_unavailable', message: 'history read refused' });
      expect(store.historyLoading).toBe(false);
      expect(store.showHistoryLoading).toBe(false);
      host.storedFailure = null;
      store.retry();
      await vi.advanceTimersByTimeAsync(0);
      expect(committedIds(store)).toEqual(['s0', 's1']);
      expect(store.loadError).toBeNull();
      expect(create).not.toHaveBeenCalled();
      expect(life.start).not.toHaveBeenCalled();
    } finally {
      store.dispose();
      vi.useRealTimers();
    }
  });

  it.each([[false, false], [false, true], [true, false], [true, true]])('a restored connection rereads idle history (released=%s, grace expired=%s)', async (released, expired) => {
    vi.useFakeTimers();
    const { store } = storeFor();
    const machine = 'history-remote-1306';
    machineRegistry.register(machine, [store.sessionId]);
    try {
      if (released) {
        store.bootstrap();
        await vi.advanceTimersByTimeAsync(0);
        expect(committedIds(store)).toEqual(['s0', 's1']);
        store.releaseTranscript();
      }
      link.state = 'closed';
      host.storedFailure = Object.assign(new Error('remote window closed'), { code: 'unreachable' });
      store.bootstrap();
      await vi.advanceTimersByTimeAsync(0);
      expect(store.showHistoryLoading).toBe(true);
      if (expired) {
        await vi.advanceTimersByTimeAsync(MACHINE_LINK_GRACE_MS);
        expect(store.loadError).toMatchObject({ kind: 'connection_lost', deviceId: machine });
        expect(store.historyLoading).toBe(false);
      } else expect(store.loadError).toBeNull();
      expect(running.watchers.size).toBe(released ? 1 : 0);
      host.storedFailure = null;
      link.state = 'open';
      for (const listener of [...link.reconnected]) listener();
      await vi.advanceTimersByTimeAsync(0);
      expect(committedIds(store)).toEqual(['s0', 's1']);
      expect(store.loadError).toBeNull();
      expect(store.historyLoading).toBe(false);
      expect(create).not.toHaveBeenCalled();
      expect(life.start).not.toHaveBeenCalled();
    } finally {
      store.dispose();
      machineRegistry.forgetMachine(machine);
      vi.useRealTimers();
    }
  });

  it('只画对话:库里那份上屏,❌ 起 agent;停着、输入框能用,没有「启动中」也没有失败那一行', async () => {
    const { store } = storeFor();
    store.bootstrap();
    await parked(store);

    expect(create, '打开就挂了它').not.toHaveBeenCalled();
    expect(life.start, '打开就请宿主起了 agent').not.toHaveBeenCalled();
    expect(committedIds(store)).toEqual(['s0', 's1']);
    expect(store.session).toBeNull();
    expect(store.starting, '停着不是「在起」').toBe(false);
    expect(store.loadError).toBeNull();
    expect(store.affordances.canSubmit).toBe(true);
    expect(store.affordances.isWorking).toBe(false);
    expect(toasts).toEqual([]);
    // 停着时运行时替它存着的队列照样摆出来(只读存档,不叫醒它)。
    expect(runtime.getStoredQueue).toHaveBeenCalledWith({ sessionId: store.runtimeSessionId });
  });

  it('停着时按停止:请宿主的 session-life 停它(用户的停),❌ 静默无操作', async () => {
    const { store } = storeFor();
    store.bootstrap();
    await parked(store);
    store.stop();
    expect(life.stop).toHaveBeenCalledWith(store.runtimeSessionId);
  });

  it('记录里补进来几轮:时间线推来的那份就地换上,❌ 再亮「加载中」', async () => {
    const { store } = storeFor();
    const loading: boolean[] = [];
    store.bootstrap();
    await parked(store);
    expect(committedIds(store), '阳控:先画的是时间线原来那份').toEqual(['s0', 's1']);
    const stop = reaction(() => store.historyLoading, (value) => loading.push(value));

    timeline.show([turn('r0', 0), turn('r1', 1), turn('s0', 2), turn('s1', 3)]);
    expect(committedIds(store)).toEqual(['r0', 'r1', 's0', 's1']);
    stop();
    expect(loading, '就地换上,❌ 闪一下加载中').not.toContain(true);
    expect(create).not.toHaveBeenCalled();
  });

  it('停着时发一句:经 custody 交给宿主,页面不自己起、不挂,库里那页不再读一遍', async () => {
    const { store } = storeFor();
    store.bootstrap();
    await parked(store);
    const readsBefore = host.storedReads;

    runInAction(() => store.submitPrompt('接着上次的来'));

    expect(custody).toHaveBeenCalledWith(store, '接着上次的来', [], [], false, undefined);
    expect(life.start).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(host.storedReads).toBe(readsBefore);
    expect(committedIds(store)).toEqual(['s0', 's1']);
  });

  it('时间线原本是空的老会话:宿主把它起起来,记录里有了的历史随时间线推来上屏', async () => {
    host.storedPages = [page()];
    create.mockImplementation(async () => liveSession());
    const { store } = storeFor();
    store.bootstrap();
    await vi.waitFor(() => expect(timeline.reads).toContain('sessionTimeline.sessionSubscribe'));
    expect(committedIds(store), '阳控:打开时是空的').toEqual([]);

    running.set(store.runtimeSessionId, 'running');
    await vi.waitFor(() => expect(store.session).not.toBeNull());
    timeline.show([turn('r0', 0), turn('r1', 1)]);
    expect(committedIds(store), '历史来自时间线').toEqual(['r0', 'r1']);
  });

  it.each(['kept', 'released', 'lost again'])('reactivation recovers a failed running-list replacement (%s)', async mode => {
    const { store } = storeFor({ providerId: 'claude', providerSessionId: 'old', model: 'recorded' });
    create.mockResolvedValue({ ...liveSession(), config: replica({ modelOptions: { selected: 'live', available: [] } }) });
    store.bootstrap();
    await parked(store);
    expect(store.model).toBe('recorded');
    if (mode !== 'lost again') running.failWith = new Error('list temporarily unavailable');
    const loseList = () => {
      const watcher = [...running.watchers][0]!;
      running.watchers.delete(watcher);
      watcher.onGone();
    };
    loseList();
    if (mode === 'lost again') loseList(); // The replacement is gone before its handle arrives.
    await Promise.resolve();
    expect(running.watchCalls).toBe(2);
    expect(running.watchers.size).toBe(0);
    running.failWith = null;
    running.set(store.sessionId, 'running');
    if (mode === 'released') store.releaseTranscript();

    store.bootstrap();
    store.bootstrap();
    await vi.waitFor(() => expect(store.model).toBe('live'));
    expect(running.watchCalls).toBe(3);
    expect(create).toHaveBeenCalledTimes(1);
    expect(life.start).not.toHaveBeenCalled();
    expect(host.storedReads).toBe(mode === 'released' ? 2 : 1);
    store.dispose();
  });

  it('replaces a running list lost before the first history page arrives', async () => {
    const history = Promise.withResolvers<StoredPage>();
    host.storedPending = history.promise;
    const { store } = storeFor();
    create.mockResolvedValue(liveSession());
    store.bootstrap();
    await vi.waitFor(() => expect(host.storedReads).toBe(1));
    const first = [...running.watchers][0]!;
    running.watchers.delete(first);
    first.onGone();
    history.resolve(page(turn('first', 0)));
    await parked(store);
    running.set(store.sessionId, 'running');
    await vi.waitFor(() => expect(store.session).not.toBeNull());
    expect(create).toHaveBeenCalledTimes(1);
    expect(life.start).not.toHaveBeenCalled();
    expect(host.storedReads).toBe(1);
    store.dispose();
  });

  it('停着时宿主把它拉起来(投递、定时):起完就挂上 —— 只附着、❌ 请宿主再起一次,不等人发一句', async () => {
    create.mockImplementation(async () => liveSession());
    const { store } = storeFor();
    store.bootstrap();
    await parked(store);

    running.set(store.runtimeSessionId, 'starting');
    expect(create, '还在起:这时挂上,引擎历史缺一截').not.toHaveBeenCalled();

    running.set(store.runtimeSessionId, 'running');
    await vi.waitFor(() => expect(store.session).not.toBeNull());
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(store.sessionId);
    expect(life.start).not.toHaveBeenCalled();
    expect(host.storedReads, '时间线那份沿用,❌ 再读一遍').toBe(1);
    expect(committedIds(store)).toEqual(['s0', 's1']);
    expect(running.watchers.size, '挂上了就不再盯会话表').toBe(0);
  });

});

describe('#980 打开一条在跑的会话', () => {
  it('只挂上(❌ 请宿主起它),库里那页不再读一遍,也不去补记录', async () => {
    create.mockImplementation(async () => liveSession());
    const { store } = storeFor();
    running.phases.set(store.runtimeSessionId, 'running');

    store.bootstrap();
    await vi.waitFor(() => expect(store.session).not.toBeNull());

    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(store.sessionId);
    expect(life.start).not.toHaveBeenCalled();
    expect(host.storedReads).toBe(1);
    expect(committedIds(store)).toEqual(['s0', 's1']);
    expect(store.loadError).toBeNull();
  });
});

describe('#980 照旧当场起的', () => {
  it('持久分叉还没分出去:打开就请宿主起(分叉就发生在首启),宿主说起好了才挂;不去问会话表', async () => {
    create.mockImplementation(async () => liveSession());
    const { store } = storeFor({ providerId: 'claude', forkFromProviderSessionId: 'prov-parent' });

    store.bootstrap();

    await vi.waitFor(() => expect(life.start).toHaveBeenCalledWith(store.sessionId));
    expect(store.starting).toBe(true);
    expect(create, '宿主还没说起好:❌ 先挂').not.toHaveBeenCalled();
    expect(running.watchCalls).toBe(0);

    life.settle(store.sessionId, 'ready');
    await vi.waitFor(() => expect(store.session).not.toBeNull());
    expect(create).toHaveBeenCalledWith(store.sessionId);
  });
});

describe('#2558 新建会话带着第一句', () => {
  it('打开 ❌ 替它起:那句话建的时候已入队、入队把它起起来;页面停着画队首那句,它跑起来了才挂', async () => {
    create.mockImplementation(async () => liveSession());
    const { store } = storeFor({ providerId: 'claude', initialQueue: [{ text: '看看这个项目的启动流程', origin: 'manual' }] });

    store.bootstrap();
    await parked(store);
    expect(life.start, '那次起不带那句话:附件还没放完时它先拿到引擎会话号,晚到的入队就会被读成跑过了').not.toHaveBeenCalled();

    const first: PendingRow = { seq: 1, messageId: 'first', preview: '看看这个项目的启动流程', text: '看看这个项目的启动流程', kind: 'ordinary', sentAt: 5000, state: 'queued', failure: null };
    life.pend(store.sessionId, 'starting', [first]);
    await vi.waitFor(() => expect(drawnNext(store)?.id).toBe('first'));
    expect(drawnNext(store), '附件还在放、引擎还在起:那句话照样在页面上').toMatchObject({ text: '看看这个项目的启动流程', starting: 'starting' });
    expect(store.isEmpty).toBe(false);

    running.set(store.runtimeSessionId, 'running');
    await vi.waitFor(() => expect(store.session).not.toBeNull());
    expect(create).toHaveBeenCalledWith(store.sessionId);
    expect(life.start).not.toHaveBeenCalled();
  });
});

describe('restoring without a pending input is stoppable', () => {
  it('keeps the restoring label and stop action until host cancellation, even with no pending message', async () => {
    const { store } = storeFor({ providerId: 'codex', providerSessionId: 'prov-old' });
    store.bootstrap();
    await parked(store);
    life.pend(store.sessionId, 'starting', []);
    expect(store.transcriptPendingId).toBeNull();
    expect(startPhase(sessionLifeView(store.runtimeSessionId))).toBe('restoring');
    expect(store.affordances.isWorking).toBe(true);
    store.stop();
    expect(life.stop).toHaveBeenCalledWith(store.runtimeSessionId);
    life.pend(store.sessionId, 'dormant', [], 'user-stop');
    expect(store.affordances.isWorking).toBe(false);
    expect(startPhase(sessionLifeView(store.runtimeSessionId))).toBeUndefined();
  });
});

describe('the first message keeps one place while its session starts', () => {
  const row = (state: PendingRow['state']): PendingRow =>
    ({ seq: 1, messageId: 'm-first', preview: '说一句你好', text: '说一句你好', kind: 'ordinary', sentAt: 5000, discardable: true, state, failure: state === 'failed' ? 'boom' : null });

  it.each([
    { record: { providerId: 'claude', providerSessionId: 'prov-old' }, label: 'restoring' },
    { record: { providerId: 'claude', forkFromProviderSessionId: 'prov-parent' }, label: 'restoring' },
    { record: { providerId: 'claude', initialQueue: [{ text: '说一句你好', origin: 'manual' }] }, label: 'starting' },
  ] as const)('uses $label in the existing process line from the host lifecycle', async ({ record, label }) => {
    const { store } = storeFor(record as Partial<Session>);
    store.bootstrap();
    life.pend(store.sessionId, 'starting', [row('queued')]);
    await vi.waitFor(() => expect(drawnNext(store)?.id).toBe('m-first'));
    expect(drawnNext(store)).toMatchObject({ starting: label, text: '说一句你好', sentAt: 5000 });
    expect(drawnNext(store)?.id).toBe('m-first');
    life.pend(store.sessionId, 'ready', [row('dispatching')]);
    await vi.waitFor(() => expect(drawnNext(store)?.delivery?.state).toBe('receiving'));
    expect(drawnNext(store), 'the host is up, this page has no lifecycle yet: still starting, on the start\'s last word (gugu-dev#2316)').toMatchObject({ id: 'm-first', starting: `${label}:session` });
    expect(store.affordances.isWorking, 'the composer reads the same value').toBe(true);
  });

  it('a dispatching message in a restoring session still shows restoring', async () => {
    const { store } = storeFor({ providerId: 'claude', providerSessionId: 'prov-old' });
    store.bootstrap();
    life.pend(store.sessionId, 'starting', [row('dispatching')]);
    await vi.waitFor(() => expect(drawnNext(store)?.id).toBe('m-first'));
    expect(drawnNext(store)).toMatchObject({ id: 'm-first', starting: 'restoring' });
    life.pend(store.sessionId, 'ready', [row('dispatching')]);
    await vi.waitFor(() => expect(drawnNext(store)?.delivery?.state).toBe('receiving'));
    expect(drawnNext(store)?.starting, 'restoring until its agent works, past the host\'s own phase, on its last word').toBe('restoring:session');
  });

  it('the transcript draws the queued head as its next turn from the start, not the tray above the composer', async () => {
    const { store } = storeFor({ providerId: 'claude', initialQueue: [{ text: '说一句你好', origin: 'manual' }] });
    store.bootstrap();
    life.pend(store.sessionId, 'starting', [row('queued')]);
    await vi.waitFor(() => expect(drawnNext(store)?.id).toBe('m-first'));
    expect(drawnNext(store)?.text).toBe('说一句你好');
    expect(store.chatState.session.state.pendingMessages.map(input => input.id), 'drawn by its host row, so the tray leaves it out').toEqual(['m-first']);
    expect(drawnNext(store), 'its clock is the send; its label the lifecycle').toMatchObject({ sentAt: 5000, starting: 'starting' });
    expect(store.isEmpty).toBe(false);

    // A history seed drops it (the transcript clears pendingPrompt on new committed turns): it is drawn again.
    runInAction(() => store.chatState.session.setPendingPrompt(null));
    store.transcriptRevision += 1;
    await vi.waitFor(() => expect(drawnNext(store)?.id).toBe('m-first'));

    life.pend(store.sessionId, 'ready', [row('dispatching')]);
    await vi.waitFor(() => expect(drawnNext(store)?.delivery?.state).toBe('receiving'));
    expect(drawnNext(store), 'still starting until its agent works, never back to the first word').toMatchObject({ starting: 'starting:session', sentAt: 5000 });

    // Taken by the agent: a host that does not draw it in its timeline has said all it will; the record draws it.
    life.pend(store.sessionId, 'ready', [row('accepted')]);
    await vi.waitFor(() => expect(drawnCopies(store, 'm-first')).toEqual([]));
  });

  it('accepted means gone from the view (the real shape): kept, then taken once history has its turn', async () => {
    const { store } = storeFor({ providerId: 'claude', initialQueue: [{ text: '说一句你好', origin: 'manual' }] });
    store.bootstrap();
    life.pend(store.sessionId, 'starting', [row('dispatching')]);
    await vi.waitFor(() => expect(drawnNext(store)?.id).toBe('m-first'));
    // The row went: no copy waits for its turn to land (one whose turn never lands stayed for good, 12-18 sample).
    life.pend(store.sessionId, 'ready', []);
    await vi.waitFor(() => expect(drawnNext(store)).toBeNull());
    runInAction(() => { store.chatState.transcript.history.seed([echoOf('m-first')]); store.transcriptRevision += 1; });
    expect(drawnNext(store)).toBeNull();
  });

  it('a seed that already holds its turn, then the acceptance: the row leaves at once, with no later change to trigger it', async () => {
    const { store } = storeFor({ providerId: 'claude', initialQueue: [{ text: '说一句你好', origin: 'manual' }] });
    store.bootstrap();
    life.pend(store.sessionId, 'ready', [row('dispatching')]);
    await vi.waitFor(() => expect(drawnNext(store)?.id).toBe('m-first'));
    runInAction(() => store.chatState.transcript.history.seed([echoOf('m-first')]));
    life.pend(store.sessionId, 'ready', []);
    await vi.waitFor(() => expect(drawnNext(store)).toBeNull());
  });

  it.each([undefined, 'prov-old'])('a failed start says so once, at the session: its queued input is not marked failed and goes on retry (%s)', async (providerSessionId) => {
    const { store } = storeFor({ providerId: 'claude', providerSessionId, initialQueue: [{ text: '说一句你好', origin: 'manual' }] });
    store.bootstrap();
    life.pend(store.sessionId, 'starting', [row('queued')]);
    await vi.waitFor(() => expect(drawnNext(store)?.id).toBe('m-first'));
    expect(drawnNext(store)?.starting).toBe(providerSessionId ? 'restoring' : 'starting');
    life.pend(store.sessionId, 'failed', [row('queued'), { ...row('dispatching'), seq: 2, messageId: 'm-second', text: 'second' }], 'start-failed');
    expect(store.affordances.isWorking, 'a failed start leaves starting, for the composer').toBe(false);
    expect(store.chatState.session.state.turnStarting, 'and for the live line (gugu-dev#2316)').toBeNull();
    expect(store.chatState.transcript.state.committedTurns.some(t => t.outcome?.kind === 'error'), 'no failed turn copies the start failure').toBe(false);
    expect(store.chatState.session.state.pendingMessages.some(input => input.delivery?.state === 'failed'), 'no row copies it either').toBe(false);
    life.pend(store.sessionId, 'starting', [row('dispatching')]);
    expect(drawnNext(store)?.id).toBe('m-first');
    store.dispose();
  });

  // What a stop holds waits in the queue above the composer (spec agent-dm-rendering §二, #224), ❌ a stopped turn of its own.
  const queued = (store: Store) => store.queuedPrompts.map(prompt => ({ id: prompt.id, text: prompt.text, locked: !!prompt.locked }));
  const noStoppedTurn = (store: Store) => expect(store.chatState.transcript.state.committedTurns.some(t => t.outcome?.kind === 'cancelled')).toBe(false);

  it('stopped mid-start: the message waits in the queue above the composer; going again puts it back as the next turn, once', async () => {
    const { store } = storeFor({ providerId: 'claude', initialQueue: [{ text: '说一句你好', origin: 'manual' }] });
    store.bootstrap();
    life.pend(store.sessionId, 'starting', [row('queued')]);
    await vi.waitFor(() => expect(store.affordances.isWorking).toBe(true));
    expect(store.affordances.canCancel).toBe(true);

    life.pend(store.sessionId, 'dormant', [{ ...row('queued'), held: true }], 'user-stop');
    await vi.waitFor(() => expect(queued(store)).toEqual([{ id: 'm-first', text: '说一句你好', locked: false }]));
    expect(drawnNext(store), 'not in the conversation: it waits').toBeNull();
    expect(store.affordances.isWorking).toBe(false);
    noStoppedTurn(store);

    // The stop lets go (sent now from the queue): the same row is on its way again, and leaves the queue.
    life.pend(store.sessionId, 'starting', [row('queued')]);
    await vi.waitFor(() => expect(drawnNext(store)?.id).toBe('m-first'));
    expect(queued(store)).toEqual([]);
  });

  // A host that draws the messages it holds in its timeline draws none of one the stop holds: the page's own copy, which
  // waited for that timeline, stayed in the conversation beside the queue's, and the composer stayed busy with no stop (#6002).
  it.each([
    ['sent from this page', true],
    ['the first message of a session this page created', false],
  ])('stopped mid-start on a host that draws its held messages, %s: it waits in the queue alone, and deleting it leaves nothing', async (_name, sent) => {
    inserts.local = true;
    onTestFinished(() => { inserts.local = false; inputState().rows = []; inputsChanged(); });
    const { store } = storeFor({ providerId: 'claude', ...(sent ? { providerSessionId: 'prov-old' } : { initialQueue: [{ text: '说一句你好', origin: 'manual' }] }) });
    store.bootstrap();
    await parked(store);
    if (sent) {
      Object.assign(inputState(), { accountId: 'test-owner', valid: () => true, rows: [{ id: 'm-first', sessionId: store.runtimeSessionId,
        accountId: 'test-owner', deviceId: null, text: '说一句你好', createdAt: 5000, queued: false }] });
      inputsChanged();
    } else runInAction(() => {
      store.transcriptPendingId = 'm-first';
      store.chatState.session.setPendingPrompt({ id: 'm-first', text: '说一句你好', sentAt: 5000, starting: 'starting', held: true });
    });
    life.pend(store.sessionId, 'starting', [row('queued')]);
    inputState().rows = [];
    inputsChanged();
    expect(drawnCopies(store, 'm-first')).toHaveLength(1);
    expect(store.affordances).toMatchObject({ isWorking: true, canCancel: true });

    for (const kind of ['stopping', 'dormant'] as const) {
      life.pend(store.sessionId, kind, [{ ...row('queued'), held: true }], 'user-stop');
      expect(drawnCopies(store, 'm-first'), kind).toEqual([]);
      expect(queued(store)).toEqual([{ id: 'm-first', text: '说一句你好', locked: false }]);
      expect(store.affordances, kind).toMatchObject({ isWorking: false, canCancel: false });
    }

    life.pend(store.sessionId, 'dormant', [], 'user-stop');
    expect(drawnCopies(store, 'm-first')).toEqual([]);
    expect(queued(store)).toEqual([]);
    expect(store.affordances.isWorking).toBe(false);
    store.dispose();
  });

  it('reopening a session the person stopped does not start it: the held message waits in the queue', async () => {
    create.mockImplementation(async () => liveSession());
    // A session the page itself starts on open (a persistent fork not yet forked): its stop still holds.
    const { store } = storeFor({ providerId: 'claude', forkFromProviderSessionId: 'prov-parent' });
    life.pend(store.sessionId, 'dormant', [{ ...row('queued'), held: true }], 'user-stop');
    store.bootstrap();
    await vi.waitFor(() => expect(queued(store).map(prompt => prompt.id)).toEqual(['m-first']));
    noStoppedTurn(store);
    expect(life.start, 'opening never undoes a stop').not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();

    life.pend(store.sessionId, 'ready', [row('dispatching')]);
    await vi.waitFor(() => expect(store.session).not.toBeNull());
  });

  it.each(['its host starts it', 'the person retries'])('a page whose session failed to start attaches once when %s', async (how) => {
    // The page has done all it does on its own.
    const settled = () => new Promise((resolve) => setTimeout(resolve, 20));
    attachment.calls.mockClear();
    create.mockImplementation(async () => liveSession());
    const failure = { at: 'channel', message: 'engine refused', cause: { name: 'Error', message: 'engine refused' } };
    const { store } = storeFor({ providerId: 'claude', forkFromProviderSessionId: 'prov-parent' });
    store.bootstrap();
    await vi.waitFor(() => expect(life.start).toHaveBeenCalled());
    life.settle(store.sessionId, 'failed', failure);
    await vi.waitFor(() => expect(store.loadError).not.toBeNull());
    await settled();
    life.start.mockClear();

    if (how === 'the person retries') {
      store.retry();
      await settled();
    }
    life.pend(store.sessionId, 'starting', []);
    expect(store.loadError).toBeNull();
    running.phases.set(store.sessionId, 'running');
    life.settle(store.sessionId, 'ready');
    await vi.waitFor(() => expect(store.session).not.toBeNull());
    await settled();
    expect(attachment.calls).toHaveBeenCalledOnce();
    expect(life.start).toHaveBeenCalledTimes(how === 'the person retries' ? 1 : 0);
    store.dispose();
  });

  describe('an engine that exited, and its host starting the session again', () => {
    const lost = { ...readyState, lifecycle: 'lost', failure: { message: 'ACP adapter exited unexpectedly (code 1)' } };
    async function startingAgain() {
      const live = liveSession();
      create.mockImplementation(async () => live);
      const { store } = storeFor();
      running.phases.set(store.sessionId, 'running');
      life.settle(store.sessionId, 'ready');
      store.bootstrap();
      await vi.waitFor(() => expect(store.session).not.toBeNull());
      live.sessionState.push(lost as never);
      await vi.waitFor(() => expect(store.loadError).toMatchObject({ kind: 'adapter_lost' }));
      life.pend(store.sessionId, 'starting', []);
      onTestFinished(() => store.dispose());
      return { store, live };
    }

    it('says no more that the engine was lost, before this page hears from the new one', async () => {
      const { store } = await startingAgain();
      expect(store.loadError).toBeNull();
      life.settle(store.sessionId, 'ready');
      expect(store.loadError).toBeNull();
    });

    it('says why, when this start fails too', async () => {
      const { store } = await startingAgain();
      const message = 'engine refused';
      life.settle(store.sessionId, 'failed', { at: 'channel', message, cause: { name: 'Error', message } });
      expect(store.loadError?.message).toContain(message);
    });

    it.each(['lost', 'starting'])('does not say it again when the link comes back during the start (the host answers %s)', async (lifecycle) => {
      const { store, live } = await startingAgain();
      const said: unknown[] = [];
      onTestFinished(reaction(() => store.loadError, (error) => { if (error) said.push(error); }, { fireImmediately: true }));
      for (const reconnected of [...link.reconnected]) reconnected();
      live.sessionState.push((lifecycle === 'lost' ? lost : { ...readyState, lifecycle }) as never, { kind: 'seed', mutationIds: [] } as never);
      await new Promise((resolve) => setTimeout(resolve, 20));
      life.settle(store.sessionId, 'ready');
      live.sessionState.push(readyState);
      await vi.waitFor(() => expect(store.session).not.toBeNull());
      expect(said).toEqual([]);
    });
  });

  it('a held delivery is not the person\'s to send or delete: it stays in the conversation, waiting, and a running turn keeps its place', async () => {
    const { store } = storeFor({ providerId: 'claude', initialQueue: [{ text: '说一句你好', origin: 'manual' }] });
    store.bootstrap();
    life.pend(store.sessionId, 'dormant', [{ ...row('queued'), kind: 'session-direct' as 'ordinary', discardable: false }], 'user-stop');
    await vi.waitFor(() => expect(store.chatState.session.state.pendingMessages.map(input => [input.id, input.delivery?.state])).toEqual([['m-first', 'receiving']]));
    expect(queued(store)).toEqual([]);
    expect(store.chatState.session.state.pendingMessages[0]?.stopped, 'held: nothing runs for it (no process row)').toBe(true);
    noStoppedTurn(store);

    const running = { ...turn('live', 9), items: [] };
    runInAction(() => store.chatState.transcript.activeTurn.set(running));
    life.pend(store.sessionId, 'ready', []);
    // Taken by the agent: its row went, and so does the page's copy; the running turn keeps its place.
    await vi.waitFor(() => expect(store.chatState.session.state.pendingMessages).toEqual([]));
    expect(store.chatState.transcript.state.activeTurnSnapshot?.id).toBe('live');
  });

  it('stopping says nothing false and an older host (no sentAt) has no clock rather than a NaN', async () => {
    const { store } = storeFor({ providerId: 'claude', initialQueue: [{ text: '说一句你好', origin: 'manual' }] });
    store.bootstrap();
    const { sentAt: _sentAt, ...old } = row('queued');
    life.pend(store.sessionId, 'starting', [old as PendingRow]);
    await vi.waitFor(() => expect(drawnNext(store)?.id).toBe('m-first'));
    expect(drawnNext(store)?.sentAt).toBeUndefined();
    life.pend(store.sessionId, 'stopping', [row('queued')]);
    await vi.waitFor(() => expect(drawnNext(store)?.starting).toBeUndefined());
  });

  // One owner: a typed row that fails stays where its host row draws it, with its failure and retry, as a delivered one does.
  it('a row that fails stays where it is drawn, once, with its failure', async () => {
    const { store } = storeFor({ providerId: 'claude', initialQueue: [{ text: '说一句你好', origin: 'manual' }] });
    store.bootstrap();
    life.pend(store.sessionId, 'starting', [row('dispatching')]);
    await vi.waitFor(() => expect(drawnNext(store)?.id).toBe('m-first'));
    life.pend(store.sessionId, 'starting', [row('failed')]);
    await vi.waitFor(() => expect(drawnNext(store)?.delivery?.state).toBe('failed'));
    expect(drawnCopies(store, 'm-first')).toHaveLength(1);
  });

  it.each(['failed', 'unknown'] as const)('a message that was not delivered (%s) does not keep an idle session working', async (state) => {
    const { store } = storeFor();
    store.bootstrap();
    await parked(store);
    life.pend(store.sessionId, 'ready', [row('queued')]);
    expect(store.affordances.isWorking).toBe(true);
    life.pend(store.sessionId, 'ready', [row(state)]);
    expect(store.affordances).toMatchObject({ isWorking: false, canCancel: false });
    store.dispose();
  });
});

describe('a start answered by session-life', () => {
  const startFresh = () => {
    create.mockImplementation(async () => liveSession());
    // A session the page itself starts on open: a persistent fork not yet forked (#2558: a new task is started by its queue).
    return storeFor({ providerId: 'claude', forkFromProviderSessionId: 'prov-parent' }).store;
  };

  it('a typed ACP refusal becomes its load error (remedies), an untyped one keeps the stage message', async () => {
    const store = startFresh();
    store.bootstrap();
    await vi.waitFor(() => expect(life.start).toHaveBeenCalled());
    life.settle(store.sessionId, 'failed', { at: 'channel', message: 'did not start',
      cause: { name: 'AcpStartFailed', message: 'did not start', data: JSON.stringify({ type: 'auth_required', message: 'Sign in to Claude' }) } });
    await vi.waitFor(() => expect(store.loadError).toEqual({ kind: 'auth_required', message: 'Sign in to Claude' }));

    const other = startFresh();
    other.bootstrap();
    await vi.waitFor(() => expect(life.start).toHaveBeenCalledWith(other.sessionId));
    life.settle(other.sessionId, 'failed', { at: 'platform', message: 'Ticket refused', cause: { name: 'Error', message: 'Ticket refused' } });
    await vi.waitFor(() => expect(other.loadError?.message).toBe('Ticket refused'));
    expect(create).not.toHaveBeenCalled();
  });

  it('opening a failed session (after a restart) only says why; it starts again only on retry (contract (e))', async () => {
    const store = startFresh();
    life.settle(store.sessionId, 'failed', { at: 'identity', message: 'No identity', cause: { name: 'Error', message: 'No identity' } });
    store.bootstrap();
    await vi.waitFor(() => expect(store.loadError?.message).toBe('No identity'));
    expect(life.start).not.toHaveBeenCalled();
    runInAction(() => store.retry());
    await vi.waitFor(() => expect(life.start).toHaveBeenCalledTimes(1));
  });

  it('a run that fails after the page attached is said on the page, without a reopen', async () => {
    const store = startFresh();
    store.bootstrap();
    await vi.waitFor(() => expect(life.start).toHaveBeenCalledTimes(1));
    life.settle(store.sessionId, 'ready');
    await vi.waitFor(() => expect(store.session).not.toBeNull());
    life.settle(store.sessionId, 'failed', { at: 'process', message: 'Worker gone', cause: { name: 'Error', message: 'Worker gone' } });
    await vi.waitFor(() => expect(store.loadError?.message).toBe('Worker gone'));
  });

  it('retry waits for the new attempt: the previous failed view does not answer it', async () => {
    const store = startFresh();
    store.bootstrap();
    await vi.waitFor(() => expect(life.start).toHaveBeenCalledTimes(1));
    life.settle(store.sessionId, 'failed', { at: 'cli', message: 'No CLI', cause: { name: 'Error', message: 'No CLI' } });
    await vi.waitFor(() => expect(store.loadError).not.toBeNull());

    runInAction(() => store.retry());
    await vi.waitFor(() => expect(life.start).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(store.loadError, 'the old failed view answered the retry').toBeNull();
    expect(create).not.toHaveBeenCalled();

    life.settle(store.sessionId, 'ready');
    await vi.waitFor(() => expect(store.session).not.toBeNull());
  });
});

describe('the parked page reads its failed state from session-life only', () => {
  const noIdentity: Failure = { at: 'identity', message: 'No identity', cause: { name: 'Error', message: 'No identity' } };

  it('a parked page whose session is failed says why and offers retry, without starting it', async () => {
    const { store } = storeFor();
    life.settle(store.sessionId, 'failed', noIdentity);
    store.bootstrap();
    expect(life.viewed.has(store.runtimeSessionId), 'the page reads the view at open').toBe(true);
    await parked(store);

    expect(store.loadError?.message).toBe('No identity');
    expect(life.start).not.toHaveBeenCalled();
    runInAction(() => store.retry());
    await vi.waitFor(() => expect(life.start).toHaveBeenCalledWith(store.runtimeSessionId));
    expect(store.loadError, 'the retried failure is not shown again').toBeNull();
  });

  it('a send on a parked page whose start then fails says why on the page', async () => {
    const { store } = storeFor();
    store.bootstrap();
    await parked(store);
    expect(store.loadError).toBeNull();

    await store.submitPrompt('接着上次的来');
    life.settle(store.sessionId, 'failed', { at: 'platform', message: 'Ticket refused', cause: { name: 'Error', message: 'Ticket refused' } });

    expect(store.loadError?.message).toBe('Ticket refused');
    expect(store.historyLoading).toBe(false);
    expect(life.start, 'the host started it, not the page').not.toHaveBeenCalled();
  });
});

describe('composer send through submitPrompt', () => {
  it('retires a successful retry only for its submission, while another task remains failed', async () => {
    const first = storeFor().store, second = storeFor().store;
    custody.mockRejectedValueOnce(new Error('first refused')).mockRejectedValueOnce(new Error('second refused'));
    await expect(first.submitPrompt('same words', [], 'first-submission')).rejects.toThrow('first refused');
    await expect(second.submitPrompt('same words', [], 'second-submission')).rejects.toThrow('second refused');
    expect(sendNotices.size).toBe(2);
    await first.submitPrompt('same words', [], 'first-submission');
    expect([...sendNotices.values()]).toHaveLength(1);
    second.dispose(); first.dispose();
  });

  it('a failed retry updates its notice; late earlier success cannot hide it', async () => {
    const { store } = storeFor();
    custody.mockRejectedValueOnce(new Error('first refused'));
    await expect(store.submitPrompt('words', [], 'retry-submission')).rejects.toThrow('first refused');
    let finish!: () => void;
    custody.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const old = store.submitPrompt('words', [], 'retry-submission');
    custody.mockRejectedValueOnce(new Error('retry refused'));
    await expect(store.submitPrompt('words', [], 'retry-submission')).rejects.toThrow('retry refused');
    expect(sendNotices.size).toBe(1);
    finish(); await old;
    expect(sendNotices.size).toBe(1);
    await store.submitPrompt('words', [], 'retry-submission');
    expect(sendNotices.size).toBe(0);
    store.dispose();
  });

  it('a new direct submission does not settle an earlier failure, including identical words', async () => {
    const { store } = storeFor();
    custody.mockRejectedValueOnce(new Error('first refused'));
    await expect(store.submitPrompt('same words')).rejects.toThrow('first refused');
    await store.submitPrompt('same words');
    expect(sendNotices.size).toBe(1);
    store.dispose();
  });

  it('a draft edit advances its explicit submission identity without settling the previous input', async () => {
    const { store } = storeFor();
    store.setDraftText('first'); const first = store.draftSubmissionId;
    custody.mockRejectedValueOnce(new Error('first refused'));
    await expect(store.submitPrompt('first', [], first)).rejects.toThrow('first refused');
    store.setDraftText('second');
    expect(store.draftSubmissionId).not.toBe(first);
    await store.submitPrompt('second', [], store.draftSubmissionId);
    expect(sendNotices.size).toBe(1);
    store.dispose();
  });

  it('a send that cannot be kept rejects to its caller (which keeps the words) and toasts once', async () => {
    const { store } = storeFor();
    store.bootstrap();
    await parked(store);
    custody.mockRejectedValueOnce(new Error('Task input needs a signed-in account'));

    await expect(store.submitPrompt('draft words')).rejects.toThrow('signed-in account');
    expect(toasts).toHaveLength(1);
  });

  it('a send while a message is being edited fails loud, never a silent drop', async () => {
    const { store } = storeFor();
    store.bootstrap();
    await parked(store);
    runInAction(() => { store.reverting = true; });

    await expect(store.submitPrompt('typed during a revert')).rejects.toThrow('being edited');
    expect(custody).not.toHaveBeenCalled();
    expect(toasts).toHaveLength(1);
  });
});

describe('侧边聊天:session-life 的分叉条目', () => {
  it('打开:先开分叉条目,再与持久会话同一条路请宿主起、起好才挂;关掉页面就结束它', async () => {
    create.mockImplementation(async () => liveSession());
    n += 1;
    const sourceId = `conv-980-${n}`;
    records.set(sourceId, { providerId: 'claude', providerSessionId: 'prov-1' });
    const store = new AcpChatStore(sourceId, 'proj-1', { id: `side-${n}`, forkFromProviderSessionId: 'prov-1' });

    store.bootstrap();

    await vi.waitFor(() => expect(life.start).toHaveBeenCalledWith(`side-${n}`));
    expect(life.fork).toHaveBeenCalledWith({ forkId: `side-${n}`, parentId: sourceId, forkFromProviderSessionId: 'prov-1' });
    expect(life.fork.mock.invocationCallOrder[0]).toBeLessThan(life.start.mock.invocationCallOrder[0]!);
    expect(create).not.toHaveBeenCalled();

    life.settle(`side-${n}`, 'ready');
    await vi.waitFor(() => expect(store.session).not.toBeNull());
    expect(create).toHaveBeenCalledWith(`side-${n}`);

    store.dispose();
    await vi.waitFor(() => expect(life.end).toHaveBeenCalledWith(`side-${n}`));
  });
});

describe('#980 打开那一下读不到会话表', () => {
  it('与开场失败同一条路说出来;「再试一次」是再打开一次,❌ 借机起它', async () => {
    running.failWith = new Error('runtime unreachable');
    const { store } = storeFor();
    store.bootstrap();
    await vi.waitFor(() => expect(store.loadError).not.toBeNull());
    expect(create).not.toHaveBeenCalled();

    running.failWith = null;
    runInAction(() => store.retry());
    await parked(store);
    expect(store.loadError).toBeNull();
    expect(create, '再试一次 = 再打开一次').not.toHaveBeenCalled();

    expect(life.start).not.toHaveBeenCalled();
  });
  it('the engine no longer has the session: opening only says why; the person\'s 「Try again (reconnect)」 asks the host to load it again', async () => {
    const { store } = storeFor({ providerId: 'claude', providerSessionId: 'prov-1', providerSessionState: 'missing' });
    await (store as unknown as { _runBootstrap(options?: { retry?: boolean }): Promise<void> })._runBootstrap();
    expect(store.loadError?.kind).toBe('provider_session_missing');
    expect(life.start).not.toHaveBeenCalled();
    store.retry();
    await vi.waitFor(() => expect(life.start).toHaveBeenCalledWith(store.sessionId));
  });
  it('the engine no longer had the session, and new input started it again: the page attaches when the host says ready and the reason goes', async () => {
    create.mockImplementation(async () => liveSession());
    const { store } = storeFor({ providerId: 'codex', providerSessionId: 'prov-1', providerSessionState: 'missing' });
    store.bootstrap();
    await vi.waitFor(() => expect(store.loadError?.kind).toBe('provider_session_missing'));
    expect(create).not.toHaveBeenCalled();

    // The record is back and the host started the session for a message: session-life says ready, the page follows it.
    life.settle(store.runtimeSessionId, 'ready');
    await vi.waitFor(() => expect(store.session).not.toBeNull());
    expect(store.loadError).toBeNull();
    expect(life.start, 'the page does not start it itself').not.toHaveBeenCalled();
  });
});


describe('#1449 every attachment entry uses the current-host ready gate', () => {
  it.each(['running-open', 'parked-wakeup', 'host-reload', 'retry-start', 'retry-open', 'new-start', 'user-stop', 'side-chat'] as const)('%s', async entry => {
    let ready!: () => void;
    const readyWait = new Promise<void>(resolve => { ready = resolve; });
    attachment.wait = readyWait;
    create.mockImplementation(async () => liveSession());
    const starts = entry === 'new-start' || entry === 'user-stop';
    const { store } = storeFor(starts ? { providerId: 'claude', forkFromProviderSessionId: 'prov-parent' }
      : { providerId: 'claude', providerSessionId: 'old-provider' });
    let opened = store;
    if (entry === 'side-chat') opened = new AcpChatStore(store.sessionId, store.projectId,
      { id: 'side-ready-' + store.sessionId, forkFromProviderSessionId: 'old-provider' });
    if (entry === 'running-open') running.phases.set(opened.runtimeSessionId, 'running');
    if (entry === 'user-stop') life.pend(opened.runtimeSessionId, 'dormant', [], 'user-stop');
    opened.bootstrap();
    if (entry === 'parked-wakeup' || entry === 'host-reload' || entry === 'retry-open' || entry === 'retry-start') {
      await parked(opened);
      if (entry === 'parked-wakeup') running.set(opened.runtimeSessionId, 'running');
      if (entry === 'host-reload') opened.reattachAfterHostReload();
      if (entry.startsWith('retry')) {
        (opened as unknown as { _reopenOnRetry: boolean })._reopenOnRetry = entry === 'retry-open';
        if (entry === 'retry-open') running.phases.set(opened.runtimeSessionId, 'running');
        opened.loadError = { kind: 'generic', message: 'previous attempt' };
        opened.retry();
      }
    }
    if (entry === 'new-start' || entry === 'retry-start' || entry === 'side-chat') {
      await vi.waitFor(() => expect(life.start).toHaveBeenCalledWith(opened.runtimeSessionId));
      life.settle(opened.runtimeSessionId, 'ready');
    }
    if (entry === 'user-stop') {
      await vi.waitFor(() => expect(opened.historyLoading).toBe(false));
      expect(life.start).not.toHaveBeenCalled();
      running.phases.set(opened.runtimeSessionId, 'running');
      life.settle(opened.runtimeSessionId, 'ready');
    }
    await vi.waitFor(() => expect(attachment.calls).toHaveBeenCalledWith(opened.runtimeSessionId));
    expect(create, 'no entry may bypass the host-ready gate').not.toHaveBeenCalled();
    ready();
    await vi.waitFor(() => expect(opened.session).not.toBeNull());
    expect(create).toHaveBeenCalledWith(opened.runtimeSessionId);
    opened.dispose(); if (opened !== store) store.dispose();
  });
});

describe('reattaching after a host restart', () => {
  it('disposes a late attachment without replacing the newer live session', async () => {
    const { store } = storeFor();
    const older = Promise.withResolvers<ReturnType<typeof liveSession>>();
    const disposeOlder = vi.fn<() => void>();
    const olderSession = { ...liveSession(), dispose: disposeOlder };
    const newerSession = liveSession();
    create.mockImplementationOnce(() => older.promise).mockResolvedValueOnce(newerSession);

    try {
      store.bootstrap();
      await parked(store);
      store.reattachAfterHostReload();
      await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1));

      store.reattachAfterHostReload();
      await vi.waitFor(() => expect(store.session).toBe(newerSession));

      older.resolve(olderSession);
      await vi.waitFor(() => expect(disposeOlder).toHaveBeenCalledTimes(1));
      expect(store.session).toBe(newerSession);
      expect(store.loadError).toBeNull();
      expect(life.start).not.toHaveBeenCalled();
    } finally {
      older.resolve(olderSession);
      store.dispose();
    }
  });

  it('surfaces an idle child session whose first utterance is absent from its transcript', async () => {
    host.storedPages = [page()];
    const { store } = storeFor({
      providerId: 'claude',
      providerSessionId: 'child-on-host',
      spawnedBySessionId: 'parent-session',
      firstUtterance: 'Continue the investigation',
    });
    create.mockResolvedValueOnce(liveSession());

    try {
      store.bootstrap();
      await parked(store);
      store.reattachAfterHostReload();

      await vi.waitFor(() => expect(store.loadError).toMatchObject({
        kind: 'generic',
        message: expect.stringContaining('ACP transcript is empty'),
      }));
      expect(store.historyLoading).toBe(false);
      expect(store.session).toBeNull();
      expect(life.start).not.toHaveBeenCalled();
    } finally {
      store.dispose();
    }
  });

  it('opens an empty side chat of a child session', async () => {
    const { store: source } = storeFor({
      providerId: 'codex',
      providerSessionId: 'child-on-host',
      spawnedBySessionId: 'parent-session',
      firstUtterance: 'Continue the investigation',
    });
    const side = new AcpChatStore(source.sessionId, source.projectId, { id: 'side-of-child', forkFromProviderSessionId: 'child-on-host' });
    create.mockResolvedValueOnce(liveSession());

    try {
      side.bootstrap();
      await vi.waitFor(() => expect(life.start).toHaveBeenCalledWith('side-of-child'));
      life.settle('side-of-child', 'ready');
      await vi.waitFor(() => expect(side.session ?? side.loadError).not.toBeNull());

      expect(side.loadError).toBeNull();
    } finally {
      side.dispose();
      source.dispose();
    }
  });

  it('recovers an interrupted attachment when the remote link returns during the grace period', async () => {
    const { store } = storeFor();
    const machine = 'bootstrap-remote-link';
    const recoveredSession = liveSession();
    const failure = Object.assign(new Error('Wire transport disconnected'), {
      name: 'WireError',
      code: 'DISCONNECTED',
    });
    const failures: NonNullable<Store['loadError']>[] = [];
    machineRegistry.register(machine, [store.runtimeSessionId]);
    const stop = reaction(() => store.loadError, (error) => {
      if (error) failures.push(error);
    });
    create.mockRejectedValueOnce(failure).mockResolvedValueOnce(recoveredSession);

    try {
      store.bootstrap();
      await parked(store);
      link.state = 'closed';
      store.reattachAfterHostReload();
      await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1));
      expect(store.session).toBeNull();

      link.state = 'open';
      for (const listener of [...link.reconnected]) listener();

      await vi.waitFor(() => expect(store.session).toBe(recoveredSession));
      expect(create).toHaveBeenCalledTimes(2);
      expect(failures).toEqual([]);
      expect(life.start).not.toHaveBeenCalled();
    } finally {
      stop();
      store.dispose();
      machineRegistry.forgetMachine(machine);
    }
  });
});

it('coalesces side-chat history refreshes while a subagent card update is in flight', async () => {
  const { store: parent } = storeFor();
  const store = new AcpChatStore(parent.sessionId, parent.projectId, {
    id: 'side-subagent-cards-' + parent.sessionId,
    forkFromProviderSessionId: 'prov-1',
  });
  const attached = liveSession();
  const emptyHistory = await attached.getHistory();
  const firstRefresh = Promise.withResolvers<typeof emptyHistory>();
  const agents = replica<AgentState[]>([]);
  const getHistory = vi.fn(attached.getHistory);
  const session = { ...attached, agents, getHistory };
  const runningChild = {
    agentId: 'child-agent',
    toolCallId: 'child-session',
    launchTurnId: 'committed-launch',
    name: 'Child',
    status: 'running',
    startedAt: 1,
    subagentSessionId: 'child-session',
    canCancel: true,
  } satisfies AgentState;
  const completedChild = {
    ...runningChild,
    status: 'completed',
    canCancel: false,
    model: 'updated-model',
  } satisfies AgentState;
  create.mockResolvedValueOnce(session);

  try {
    store.bootstrap();
    await vi.waitFor(() => expect(life.start).toHaveBeenCalledWith(store.runtimeSessionId));
    life.settle(store.runtimeSessionId, 'ready');
    await vi.waitFor(() => expect(store.session).toBe(session));

    const before = getHistory.mock.calls.length;
    getHistory.mockImplementationOnce(() => firstRefresh.promise);
    agents.push([runningChild]);
    await vi.waitFor(() => expect(getHistory).toHaveBeenCalledTimes(before + 1));

    agents.push([{ ...runningChild, output: 'streaming text' }]);
    agents.push([{ ...completedChild, model: 'initial-model' }]);
    agents.push([completedChild]);
    expect(getHistory).toHaveBeenCalledTimes(before + 1);

    firstRefresh.resolve(emptyHistory);
    await vi.waitFor(() => expect(getHistory).toHaveBeenCalledTimes(before + 2));
    agents.push([{ ...completedChild, output: 'more text' }]);
    expect(getHistory).toHaveBeenCalledTimes(before + 2);
  } finally {
    firstRefresh.resolve(emptyHistory);
    store.dispose();
    parent.dispose();
  }
});

// @@@host-emits-inserts: a host row has one writer. A host that draws the messages it holds in its timeline (#5882) is it;
// on one that does not (pty, a release before 0.3.27), the page draws the row while the host holds it, and no longer.
describe('the page draws a host row only while the host holds it, and only for a host that does not draw it itself', () => {
  const row = (messageId: string, state: PendingRow['state'], extra: Partial<PendingRow> = {}): PendingRow =>
    ({ seq: 1, messageId, preview: 'hi', text: 'hi', kind: 'ordinary', sentAt: 5000, state, failure: state === 'failed' ? 'boom' : null, ...extra });
  async function opened(version: string | null) {
    const { store } = storeFor();
    const machine = version === null ? null : `host-${version}`;
    if (machine) machineRegistry.register(machine, [store.sessionId]);
    inserts.local = version === null;
    link.appVersion = version;
    host.storedPages = [page(turn('s0', 0))];
    store.bootstrap();
    await parked(store);
    return { store, done: () => { store.dispose(); if (machine) machineRegistry.forgetMachine(machine); link.appVersion = null; inserts.local = false; } };
  }

  // The sample (12-18): «hi» sent while the agent was signed out, taken by a 0.3.27 host into its v2 journal; the host went
  // back to 0.3.26, whose timeline has no such turn, and the page kept drawing «hi» last with its turn running, for good.
  it('a message an old host took, which its timeline does not have, is not drawn, held or let go', async () => {
    const { store, done } = await opened('0.3.26-beta.49945459983.1');
    try {
      life.pend(store.sessionId, 'ready', [row('hi', 'accepted')]);
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(drawnCopies(store, 'hi')).toEqual([]);
      life.pend(store.sessionId, 'ready', []);
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(drawnCopies(store, 'hi')).toEqual([]);
    } finally { done(); }
  });

  it('a failed row an old host holds is drawn with its resend while the host holds it, and goes with the row', async () => {
    const { store, done } = await opened('0.3.26');
    try {
      life.pend(store.sessionId, 'ready', [row('lost', 'failed', { resendable: true, discardable: true } as Partial<PendingRow>)]);
      await vi.waitFor(() => expect(drawnCopies(store, 'lost')).toMatchObject([{ delivery: { state: 'failed', retryable: true } }]));
      life.pend(store.sessionId, 'ready', []);
      await vi.waitFor(() => expect(drawnCopies(store, 'lost')).toEqual([]));
    } finally { done(); }
  });

  it.each([['this computer', null], ['a 0.3.27 host', '0.3.27'], ['a 0.3.27 Beta host', '0.3.27-beta.50154109156.1']])(
    'on %s the same failed row is the timeline\'s alone: the page draws no copy of it', async (_name, version) => {
      const { store, done } = await opened(version);
      try {
        life.pend(store.sessionId, 'ready', [row('lost', 'failed', { resendable: true, discardable: true } as Partial<PendingRow>)]);
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(drawnCopies(store, 'lost')).toEqual([]);
        expect(committedIds(store)).not.toContain('lost:failed');
      } finally { done(); }
    });
});
