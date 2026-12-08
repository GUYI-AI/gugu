// @vitest-environment jsdom
/**
 * #3500 / #3507 —— 会话不在时，有副作用的动作不许静默无操作。
 *
 * 落在 `session-main`（`apps/desktop/src/session/**\/*.test.ts`，**进 CI 闸**），
 * 用 jsdom pragma 换到 DOM（先例：`lib/theme/host-theme.test.ts`）。
 *
 * 发送不在此列:不论挂没挂上,发送与排队都只走 custody(发送方 outbox → 宿主 session_pending),
 * 没收下时还字、报错的是 `sendThroughCustody` 自己。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocalePreference } from '@/i18n';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { reaction, runInAction } from 'mobx';
import { WireError } from '@gugu/session-wire';
import { installAcpChatStoreHost } from './acp-chat-store.test-host';

const custody = vi.fn(async (..._args: unknown[]) => {});
vi.mock('./queue-native-input', () => ({ sendThroughCustody: custody, canQueueNativeInput: () => false }));
const changeQueue = vi.fn(async (_sessionId: string, _action: unknown) => {});
const waitingRow = (messageId: string, seq: number) => ({ seq, messageId, kind: 'session-direct', text: messageId, preview: messageId, state: 'queued', waits: true, failure: null });
vi.mock('../stores/session-life-views', async (importOriginal) => ({
  ...await importOriginal<typeof import('../stores/session-life-views')>(),
  changeSessionQueue: changeQueue,
  sessionLifeView: () => ({ pending: { count: 2, items: [waitingRow('local-1', 1), waitingRow('local-2', 2)] } }),
}));

const toasts: Array<{ title: string; description?: string; variant?: string }> = [];
vi.mock('@/lib/loading/LoadingIndicator', () => ({ LoadingIndicator: () => null }));
vi.mock('@/lib/notices', async original => {
  const notices = await original<typeof import('@/lib/notices')>();
  return { ...notices, notify: (notice: import('@/lib/notices').Notice) => { toasts.push(notice as typeof toasts[number]); return notices.notify(notice); } };
});
const sessionRespond = vi.fn(async (_input: unknown): Promise<unknown> => ({ ok: true, value: { accepted: true } }));
vi.mock('@renderer/lib/ipc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@renderer/lib/ipc')>()),
  rpcOn: () => ({ sessionTimeline: { sessionRespond } }),
}));
vi.mock('@renderer/lib/hooks/use-toast', async () => ({ toast: (await import('@/lib/notices')).notify }));


type StoreModule = typeof import('./acp-chat-store');
type StoreCtor = StoreModule['AcpChatStore'];
installAcpChatStoreHost();
const { AcpChatStore, isVisibleQueuedPrompt }: StoreModule = await import('./acp-chat-store');
// app-state-ref is bound when app-state loads; this import loaded app-state only through modules that read the ref.
await import('@renderer/lib/stores/app-state');

let seq = 0;
function makeStore(): InstanceType<StoreCtor> {
  seq += 1;
  const store = new AcpChatStore(`conv-3500-${seq}`, 'proj-1');
  // 这就是被测场景本身：会话对象不在。
  store.session = null;
  return store;
}
/** Only a side chat reconciles its history with its runtime; every other session draws its timeline. */
function makeSideChat(): InstanceType<StoreCtor> {
  seq += 1;
  const store = new AcpChatStore(`conv-3500-${seq}`, 'proj-1', { id: `side-3500-${seq}`, forkFromProviderSessionId: 'native-parent' });
  store.session = null;
  return store;
}

beforeEach(() => {
  toasts.length = 0;
  custody.mockClear();
  changeQueue.mockClear();
});

describe('#3500 发送只走 custody', () => {
  it('发送不论挂没挂上都交给 custody(在跑时由宿主排在后面),❌ 直接发给运行时', () => {
    const store = makeStore();
    store.submitPrompt('现在发送');
    store.submitPrompt('稍后发送');
    // 挂上了也一样:句柄上没有发送的口子,一旦被调到就会抛。
    store.session = {
      sessionState: { current: () => ({ isGenerating: false, pendingPermissions: [] }) },
      // oxlint-disable-next-line typescript/no-explicit-any -- 测试替身边界
    } as any;
    store.submitPrompt('挂上之后');
    expect(custody.mock.calls.map(([, text]) => text)).toEqual(['现在发送', '稍后发送', '挂上之后']);
    expect(toasts).toEqual([]);
  });

  it('keeps the submit capability after a startup failure, a missing engine included: sending is how it starts again', () => {
    const store = makeStore();
    const seen: boolean[] = [];
    const dispose = reaction(() => store.affordances.canSubmit, value => seen.push(value), { fireImmediately: true });
    try {
      runInAction(() => {
        store.historyLoading = false;
        store.loadError = { kind: 'auth_required', message: 'sign in' };
      });
      expect(store.affordances.canSubmit).toBe(true);
      store.submitPrompt('wait for sign-in');
      expect(custody).toHaveBeenCalledWith(store, 'wait for sign-in', [], []);
      runInAction(() => { store.loadError = { kind: 'harness_not_installed', message: 'install first' }; });
      expect(store.affordances.canSubmit).toBe(true);
      expect(seen).toEqual([true]);
    } finally { dispose(); }
  });
});

describe('#3507 会话不在时的其余副作用', () => {
  setLocalePreference('zh-CN');
  const absentSessionActions: Array<[
    label: string,
    title: string,
    invoke: (store: InstanceType<StoreCtor>) => void | Promise<unknown>,
  ]> = [
    ['change mode', translateSessionMessage('acpFailure.changeSetting'), (store) => store.setMode('mode-1')],
    ['change effort', translateSessionMessage('acpFailure.changeSetting'), (store) => store.setEffort('high')],
  ];
  // The waiting messages are the host's rows: a change goes to the host with or without a native session, and its refusal is said.
  const refusedQueueActions: Array<[label: string, title: string, invoke: (store: InstanceType<StoreCtor>) => void | Promise<unknown>]> = [
    ['edit queued prompt', translateSessionMessage('acpFailure.editQueued'), (store) => store.editQueuedPrompt('local-1', 'edit')],
    ['delete queued prompt', translateSessionMessage('acpFailure.editQueued'), (store) => store.deleteQueuedPrompt('local-1')],
    ['reorder queued prompts', translateSessionMessage('acpFailure.editQueued'), (store) => store.reorderQueuedPrompts(['local-2', 'local-1'])],
    ['send queued prompt now', translateSessionMessage('acpFailure.sendMessage'), (store) => store.sendQueuedPromptNow('local-1', { steers: false })],
    ['steer queued prompt now', translateSessionMessage('acpFailure.sendMessage'), (store) => store.sendQueuedPromptNow('local-1', { steers: true })],
  ];

  it.each(refusedQueueActions)('%s refused by the host fails loudly', async (_label, title, invoke) => {
    const store = makeStore();
    changeQueue.mockRejectedValueOnce(new Error('The queued message already went'));
    await invoke(store);
    await vi.waitFor(() => expect(toasts.some((entry) => entry.title === title), `${title} was silently skipped`).toBe(true));
    expect(toasts.at(-1)?.variant).toBe('destructive');
    store.dispose();
  });

  it.each(absentSessionActions)('%s fails loudly', async (_label, title, invoke) => {
    const store = makeStore();
    await invoke(store);
    expect(toasts.some((entry) => entry.title === title), `${title} was silently skipped`).toBe(true);
    expect(toasts.at(-1)?.description).toBe(translateSessionMessage('sessionError.settingFailedRetry'));
    expect(JSON.stringify(toasts)).not.toContain('ACP session is not connected');
    expect(toasts.at(-1)?.variant).toBe('destructive');
  });

  it('reorders the host\'s waiting messages without requiring a native session', async () => {
    const store = makeStore();
    store.reorderQueuedPrompts(['local-2', 'local-1']);
    expect(changeQueue).toHaveBeenCalledWith(store.runtimeSessionId, { kind: 'reorder', ids: ['local-2', 'local-1'] });
    expect(toasts).toEqual([]);
    store.dispose();
  });

  // 2026-10-02 生产:记着的模型下架 ⇒ 引擎起不来 ⇒ 换模型被「not connected」拦下,会话永远换不走。
  // 换模型不需要活会话:交回 restart-required,由面板走「宿主先写记录、再起」的重开路。
  it('change model without a live session asks for a restart on that model instead of "not connected"', async () => {
    const store = makeStore();
    await expect(store.setModel('model-1')).resolves.toEqual({ kind: 'restart-required', requestedValue: 'model-1' });
    expect(toasts.some((entry) => entry.title === translateSessionMessage('acpFailure.changeSetting'))).toBe(false);
  });

  it('history refresh fails loudly while still releasing its retained frame', async () => {
    const store = makeSideChat();
    await (
      store as unknown as {
        _refreshHistory: () => Promise<void>;
      }
    )._refreshHistory();
    expect(toasts.some((entry) => entry.title === translateSessionMessage('acpFailure.refreshHistory'))).toBe(true);
  });

  // A lost link is not a failed reconciliation: the turn stays on screen, the transcript says the connection
  // is down (reconcileAwaitingLink), and the same reconciliation runs again on the next connection.
  it('waits for the connection instead of toasting a disconnected history refresh', async () => {
    const store = makeSideChat();
    const whenConnected = vi.fn(() => new Promise<number>(() => {}));
    store.session = { getHistory: async () => { throw new WireError('DISCONNECTED', 'Wire transport disconnected'); }, whenConnected } as never;
    const before = toasts.length;
    await (store as unknown as { _refreshHistory: () => Promise<void> })._refreshHistory();
    expect(toasts.length).toBe(before);
    expect(whenConnected).toHaveBeenCalledTimes(1);
    expect(store.reconcileAwaitingLink).toBe(true);
  });

  it('history reconciliation does not erase a newer active turn', async () => {
    const store = makeSideChat();
    const oldTurn = {
      id: 'old-turn',
      seq: 0,
      startedAt: 1,
      initiator: 'user' as const,
      items: [{ kind: 'message' as const, id: 'old-user', seq: 0, role: 'user' as const, text: 'old' }],
      outcome: { kind: 'done' as const, reason: 'end_turn' as const },
    };
    const newTurn = {
      id: 'new-turn',
      seq: 1,
      startedAt: 2,
      initiator: 'user' as const,
      items: [{ kind: 'message' as const, id: 'new-user', seq: 0, role: 'user' as const, text: 'new' }],
    };
    let resolveHistory!: (result: {
      success: true;
      data: { turns: typeof oldTurn[]; nextCursor: null };
    }) => void;
    store.session = {
      activeTurn: { current: () => newTurn },
      getHistory: () =>
        new Promise((resolve) => {
          resolveHistory = resolve;
        }),
      // The source already has the newer live turn when history reconciliation resolves.
    } as any;
    store.chatState.transcript.activeTurn.set(oldTurn);

    const refresh = (
      store as unknown as { _refreshHistory: () => Promise<void> }
    )._refreshHistory();
    store.chatState.transcript.activeTurn.set(newTurn);
    expect(store.chatState.transcript.state.activeTurnSnapshot).toMatchObject({ id: 'new-turn' });
    resolveHistory({ success: true, data: { turns: [oldTurn], nextCursor: null } });
    await refresh;

    expect(store.chatState.transcript.state.activeTurnSnapshot).toMatchObject({ id: 'new-turn' });
    expect(store.chatState.transcript.state.committedTurns).toHaveLength(1);
  });

  it('a permission decision goes to the host timeline, with or without a native session', async () => {
    const store = makeStore();
    store.resolvePermission('request-3507', 'allow-once');
    await vi.waitFor(() => expect(sessionRespond).toHaveBeenCalledWith({
      conversationId: store.runtimeSessionId, itemId: 'request-3507', kind: 'permission', optionId: 'allow-once', by: 'desktop',
    }));
    expect(toasts).toEqual([]);
  });

  it('a denial note the host could not send comes back to the draft, loudly', async () => {
    const store = makeStore();
    sessionRespond.mockResolvedValueOnce({ ok: false, error: { code: 'note_not_sent', message: 'offline' } });
    store.resolvePermission('request-3507', 'reject-once', 'use the staging db instead');
    await vi.waitFor(() => expect(toasts.some((entry) => entry.title === translateSessionMessage('acpFailure.resolvePermission'))).toBe(true));
    expect(store.draftText).toBe('use the staging db instead');
  });
});

describe('#5636 mid-turn permission mode feedback', () => {
  function makeWorkingStore(setModeOption: (modeId: string) => Promise<unknown>) {
    const store = makeStore();
    let selected = 'full-access';
    const state: {
      isGenerating: boolean;
      activeTurnId: string | null;
      pendingPermissions: never[];
    } = {
      isGenerating: true,
      activeTurnId: 'turn-1',
      pendingPermissions: [],
    };
    store.session = {
      config: { current: () => ({ modeOptions: { selected } }) },
      sessionState: { current: () => state },
      setModeOption: async (modeId: string) => {
        const result = await setModeOption(modeId);
        if ((result as { success?: boolean }).success !== false) selected = modeId;
        return result;
      },
      // focused renderer session boundary
    } as any;
    return { store, state };
  }

  it('shows the selected mode immediately, with no notice about which reply it reaches', async () => {
    const { store, state } = makeWorkingStore(async () => ({
      success: true,
      data: { status: 'applied' },
    }));

    store.setMode('read-only');

    expect(store.permissionMode).toBe('read-only');
    await Promise.resolve();
    expect(store.permissionMode).toBe('read-only');

    state.isGenerating = false;
    state.activeTurnId = null;
    expect(store.permissionMode).toBe('read-only');
  });

  it('rolls the optimistic mode back and reports a failed update', async () => {
    const { store } = makeWorkingStore(async () => ({
      success: false,
      error: { type: 'set_mode_failed', message: 'provider unavailable' },
    }));

    store.setMode('read-only');
    expect(store.permissionMode).toBe('read-only');
    await Promise.resolve();
    await Promise.resolve();

    expect(store.permissionMode).toBe('full-access');
    expect(toasts.some((entry) => entry.title === translateSessionMessage('acpFailure.changeSetting'))).toBe(true);
  });
});

describe('queued prompt visibility and reorder', () => {
  it('keeps typed prompts visible and hands the host an older runtime\'s order; the host keeps its hidden slots', () => {
    const store = makeStore();
    const current = [
      { id: 'manual-1', text: 'manual 1', origin: 'manual' as const, createdAt: 1, updatedAt: 1 },
      { id: 'typed-1', text: 'typed 1', origin: 'typed' as const, createdAt: 2, updatedAt: 2 },
      { id: 'communication-1', text: 'communication 1', origin: 'communication' as const, createdAt: 3, updatedAt: 3 },
      { id: 'manual-2', text: 'manual 2', origin: 'manual' as const, createdAt: 4, updatedAt: 4 },
    ];
    store.session = { sessionState: { current: () => ({ queuedPrompts: current }) } } as never;
    expect(current.filter(isVisibleQueuedPrompt).map((prompt) => prompt.id)).toEqual(['manual-1', 'typed-1', 'manual-2']);
    expect(store.queuedPrompts.map(prompt => prompt.id)).toEqual(['manual-1', 'typed-1', 'manual-2', 'local-1', 'local-2']);
    store.reorderQueuedPrompts(['manual-2', 'typed-1', 'manual-1', 'local-1', 'local-2']);
    expect(changeQueue).toHaveBeenCalledWith(store.runtimeSessionId, { kind: 'reorder', ids: ['manual-2', 'typed-1', 'manual-1'] });
  });
});

describe('#6448 park: only background agents running', () => {
  function storeWithState(state: Record<string, unknown>) {
    const store = makeStore();
    store.session = {
      sessionState: { current: () => ({ pendingPermissions: [], canSubmit: true, canCancel: true, ...state }) },
      // focused renderer session boundary
    } as any;
    return store;
  }

  it('the composer sends instead of queueing: park is not the agent working', () => {
    const store = storeWithState({ lifecycle: 'ready', isGenerating: true, backgroundAgentCount: 1 });
    expect(store.affordances.isWorking).toBe(false);
    expect(store.affordances.isBusy, 'something is still running in the session').toBe(true);
  });

  it('control: the agent is working (whoever started it) or cancelling', () => {
    expect(storeWithState({ lifecycle: 'working', isGenerating: true }).affordances.isWorking).toBe(true);
    expect(storeWithState({ lifecycle: 'cancelling', isGenerating: true }).affordances.isWorking).toBe(true);
  });

  it('an input still on its way occupies the session but offers no stop; taken by its host, a stop reaches its turn', () => {
    for (const state of ['sending', 'receiving', 'waiting'] as const) {
      const store = storeWithState({ lifecycle: 'ready', isGenerating: false });
      store.chatState.session.setPendingPrompt({ id: `p-${state}`, text: 'hi', sentAt: 1, delivery: { state } });
      expect(store.affordances.isWorking, `${state}: a new input queues behind it`).toBe(true);
      expect(store.affordances.canCancel, `${state}: nothing runs for a stop to reach`).toBe(false);
    }
    const taken = storeWithState({ lifecycle: 'ready', isGenerating: false });
    taken.chatState.session.setPendingPrompt({ id: 'p-accepted', text: 'hi', sentAt: 1, delivery: { state: 'accepted' } });
    expect(taken.affordances).toMatchObject({ isWorking: true, canCancel: true });
    expect(storeWithState({ lifecycle: 'working', isGenerating: true }).affordances.canCancel).toBe(true);
  });
});
