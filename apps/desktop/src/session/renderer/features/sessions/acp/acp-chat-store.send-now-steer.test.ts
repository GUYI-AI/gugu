// @vitest-environment jsdom
/**
 * #6574 排队消息的「立即发送」:渲染层只把「这一条现在发、这家能不能插话」交给宿主(`changeSessionQueue`),
 * 能插就插进在飞的那一轮、插不了就排到下一条并取消在跑的那轮,都由宿主定(`conversation-queue.test.ts`)。
 * 这里管的是渲染层这半:动作原样交过去,宿主拒了要说出来,同一条消息的失败只留一条提示。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installSessionInputOutbox, memoryOutboxStorage, settle as settleOutbox, type InstalledSessionInputs } from '../../../../../../../../tests/helpers/sessionInputOutbox';
import { SessionInputAdmissionError } from '@gugu/core/shared/sessionInputAdmission';
import { enqueueSessionInput, state as inputState } from '@/lib/outbox/kinds/sessionInput';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import type { LifeView } from '@shared/core/sessions/session-life';
import { installAcpChatStoreHost } from './acp-chat-store.test-host';

vi.mock('@renderer/lib/acp/runtime-client', () => ({
  getAcpRuntimeClient: async () => ({}),
}));
const lifeView = vi.hoisted(() => vi.fn<() => LifeView | undefined>());
const changeQueue = vi.hoisted(() => vi.fn(async (_sessionId: string, _action: unknown) => {}));
vi.mock('../stores/session-life-views', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../stores/session-life-views')>();
  return { ...actual, changeSessionQueue: changeQueue,
    sessionLifeView: (sessionId: string) => lifeView() ?? actual.sessionLifeView(sessionId) };
});
const toasts = vi.hoisted(() => [] as Array<{ title?: string }>);
const visible = vi.hoisted(() => new Map<string | number, string>());
vi.mock('sonner', () => {
  let sequence = 0;
  const show = (title: string, options?: { id?: string }) => { const id = options?.id ?? ++sequence; visible.set(id, title); return id; };
  return { toast: Object.assign(show, { error: show, info: show, warning: show, success: show, dismiss: (id: string | number) => visible.delete(id) }) };
});
vi.mock('@/lib/loading/LoadingIndicator', () => ({ LoadingIndicator: () => null }));
vi.mock('@/lib/notices', async original => {
  const notices = await original<typeof import('@/lib/notices')>();
  return { ...notices, notify: (notice: import('@/lib/notices').Notice) => { toasts.push({ ...notice, title: notices.noticeText(notice.title) }); return notices.notify(notice); } };
});
vi.mock('@renderer/lib/hooks/use-toast', async () => ({ toast: (await import('@/lib/notices')).notify }));

installAcpChatStoreHost();
const { AcpChatStore } = await import('./acp-chat-store');
// app-state-ref is bound when app-state loads; this import loaded app-state only through modules that read the ref.
await import('@renderer/lib/stores/app-state');

let seq = 0;
function makeStore(lifecycle: 'ready' | 'working' = 'working') {
  seq += 1;
  const store = new AcpChatStore(`conv-6574-${seq}`, 'proj-1');
  const session = {
    sessionState: {
      current: () => ({
        lifecycle,
        pendingPermissions: [],
        activeTurnId: lifecycle === 'working' ? 'turn-1' : null,
        queuedPrompts: [],
      }),
    },
  };
  store.session = session as never;
  return { store, session };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  toasts.length = 0; visible.clear(); lifeView.mockReset();
  changeQueue.mockReset();
  changeQueue.mockResolvedValue(undefined);
});

describe('#6574 立即发送交给宿主', () => {
  it('hands the host this message; the host decides insert or interrupt', async () => {
    const { store } = makeStore();
    store.sendQueuedPromptNow('q-2');
    await settle();
    expect(changeQueue).toHaveBeenCalledExactlyOnceWith(store.runtimeSessionId, { kind: 'send-now', id: 'q-2' });
    expect(toasts).toEqual([]);
  });

  it('keeps accepted insert intent in the queue until delivery and ignores repeat clicks', async () => {
    const { store } = makeStore();
    const row = { seq: 2, messageId: 'q-2', text: 'later message', preview: '', kind: 'session-direct',
      state: 'queued', waits: true, failure: null } as const;
    const show = (item: LifeView['pending']['items'][number]) => {
      lifeView.mockReturnValue({ sessionId: store.runtimeSessionId, version: 1, kind: 'ready', stage: null,
        pending: { count: 1, items: [item] }, hold: null, failure: null, lastExit: null, nativeSession: null });
    };
    show(row);
    expect(store.queuedPrompts).toEqual([expect.not.objectContaining({ locked: true })]);
    const { promise, resolve } = Promise.withResolvers<void>();
    changeQueue.mockReturnValueOnce(promise);
    store.sendQueuedPromptNow('q-2');
    store.sendQueuedPromptNow('q-2');
    expect(changeQueue).toHaveBeenCalledTimes(1);
    resolve();
    await settle();

    show({ ...row, inserted: true });
    // Use a new renderer view over the same host snapshot, without waiting for the preceding engine receipt.
    const read = (await import('./acp-chat-store-queue')).queuedPrompts;
    expect(read(store)).toEqual([expect.objectContaining({ id: 'q-2', locked: true, awaitingReceipt: true })]);
    store.sendQueuedPromptNow('q-2');
    expect(changeQueue).toHaveBeenCalledTimes(1);
    show({ ...row, state: 'dispatching', inserted: true });
    expect(read(store)).toEqual([]);
    show({ ...row, held: true });
    expect(read(store)).toEqual([expect.not.objectContaining({ locked: true })]);
    show({ ...row, state: 'failed', failure: 'refused' });
    expect(read(store)).toEqual([]);
  });

  it('插话失败要说出来', async () => {
    const { store } = makeStore();
    changeQueue.mockRejectedValueOnce(new Error('The queued message already went'));
    store.sendQueuedPromptNow('q-2');
    await settle();
    expect(toasts.map((entry) => entry.title)).toEqual([translateSessionMessage('acpFailure.sendMessage')]);
  });
});

it('keeps one notice per queued message across failed retries and retires only its successful retry', async () => {
  const { store } = makeStore();
  changeQueue.mockRejectedValue(new Error('refused'));
  store.sendQueuedPromptNow('q-1');
  store.sendQueuedPromptNow('q-2');
  await settle();
  expect(visible.size).toBe(2);
  store.sendQueuedPromptNow('q-1');
  await settle();
  expect(visible.size).toBe(2);
  changeQueue.mockResolvedValue(undefined);
  store.sendQueuedPromptNow('q-1');
  await settle();
  expect(visible.size).toBe(1);
});

let installed: InstalledSessionInputs | undefined;
afterEach(() => { installed?.dispose(); installed = undefined; });

it('retries a rejected input through the real outbox, preserving another message failure', async () => {
  const { store } = makeStore();
  const storage = memoryOutboxStorage();
  let refuse = true;
  installed = installSessionInputOutbox({ storage, send: async () => {
    if (refuse) throw new SessionInputAdmissionError('refused', 'rejected');
  } });
  const a = await enqueueSessionInput({ deviceId: null, sessionId: store.runtimeSessionId, text: 'same words', queued: false });
  const b = await enqueueSessionInput({ deviceId: null, sessionId: store.runtimeSessionId, text: 'same words', queued: false });
  await settleOutbox();
  const write = vi.spyOn(storage, 'write').mockRejectedValue(new Error('storage unavailable'));
  store.retryPendingInput(a.id); store.retryPendingInput(b.id);
  await vi.waitFor(() => expect(visible.size).toBe(2));
  write.mockRestore(); await settleOutbox(); installed.outbox.kick(); await settleOutbox();
  refuse = false;
  store.retryPendingInput(a.id);
  await vi.waitFor(() => expect(visible.size).toBe(1));
  await vi.waitFor(() => expect(inputState().rows.map(input => input.id)).toEqual([b.id]));
});

it.each([['/compact', true], ['go on', false]])('an inserted %s is drawn in the queue from the first frame: %s', async (text, queued) => {
  const { store } = makeStore();
  installed = installSessionInputOutbox({ send: () => new Promise(() => {}) });
  await store.submitPrompt(text, [], undefined, [], true);
  expect(inputState().rows).toMatchObject([{ text, queued, steerIfBusy: true }]);
});

it('keeps host-owned unknown retries message-owned even before they enter the local pending projection', async () => {
  const { store } = makeStore();
  let refuse = true;
  const retried: string[] = [];
  installAcpChatStoreHost(async (channel, ...args) => {
    if (channel === 'sessions.lifeView') return { sessionId: store.runtimeSessionId, kind: 'ready', version: 1,
      pending: { items: ['host-a', 'host-b'].map(messageId => ({ messageId, state: 'unknown', resendable: true })), count: 0 } };
    if (channel === 'sessions.lifeRetryUnknown') {
      expect(args[0]).toBe(store.runtimeSessionId); retried.push(args[1]);
      if (refuse) throw new Error('host retry refused');
      // This RPC now distinguishes completion from a required native-delivery confirmation.
      return { kind: 'done' };
    }
    return [];
  });
  await (await import('../stores/session-life-views')).readSessionLife(store.runtimeSessionId);
  expect(store.chatState.session.state.pendingMessages).toEqual([]);
  store.retryPendingInput('host-a'); store.retryPendingInput('host-b');
  await vi.waitFor(() => expect(visible.size).toBe(2));
  store.retryPendingInput('host-a'); await settle();
  expect(visible.size).toBe(2);
  refuse = false; store.retryPendingInput('host-a');
  await vi.waitFor(() => expect(visible.size).toBe(1));
  expect(retried).toEqual(['host-a', 'host-b', 'host-a', 'host-a']);
});

it('settles the host row notice through its real discard RPC rather than the sender rejected-input branch', async () => {
  const { store } = makeStore();
  const discard = vi.fn<() => Promise<void>>(async () => { throw new Error('host discard refused'); });
  installAcpChatStoreHost(async (channel, ...args) => {
    if (channel === 'sessions.lifeDiscard') { expect(args).toEqual([store.runtimeSessionId, 'host-row']); return discard(); }
    return [];
  });
  store.discardRejectedInput('host-row');
  await vi.waitFor(() => expect(visible.size).toBe(1));
  discard.mockResolvedValue(undefined); store.discardRejectedInput('host-row');
  await vi.waitFor(() => expect(visible.size).toBe(0));
  expect(discard).toHaveBeenCalledTimes(2);
});
