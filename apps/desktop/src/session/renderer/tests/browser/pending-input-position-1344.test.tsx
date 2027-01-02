// Regression of the six original #1344 paint-boundary counterexamples, under the approved send/receive distinction.
// Real: editor/composer -> store.submitPrompt -> custody bridge -> IndexedDB outbox,
// Life mirror/_drawLifeHead, connectSession, transcript view and both queue components.
// Controlled boundaries: host RPC, host Life events, and runtime live replicas.
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { createRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { observable, reaction, runInAction } from 'mobx';
import { observer } from 'mobx-react-lite';
import { createChatView, type TranscriptTurn } from '@gugu/session-chat-ui';
import { ChatComposer, MessageProvider, type PromptEditorRef } from '@gugu/session-ui/react/components';
import { lifeInserts, type LifeView } from '@shared/core/sessions/session-life';
import { drawnWith, echoOf, insertTurn, InsertPlaces } from '@gugu/session-core/session-record/inserts';
import type { SessionpageQueueAction } from '@gugu/session-core/session-record/contract';
import { i18n } from '@/i18n';
import { registerSessionLocaleResources } from '@renderer/localization/locale-store';
import { nativeComposerAppearance, nativeChatAppearance } from '@renderer/lib/chat/native-chat-appearance.css';
import type { SessionInput } from '@/lib/sessionInput';
import { openOutboxStorage } from '@/lib/outbox/storage';
import type { OutboxStorage } from '@/lib/outbox/core';
import { installSessionInputOutbox } from '../../../../../../../tests/helpers/sessionInputOutbox';
import { state as outboxState, retrySessionInputs, subscribeSessionInputs } from '@/lib/outbox/kinds/sessionInput';
import { SessionInputQueue } from '@/components/chat/SessionInputQueue';
import { sessionLifeView } from '@renderer/features/sessions/stores/session-life-views';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { rpcOn } from '@renderer/lib/ipc';
import { until } from '../../../../../../../tests/support/awaitCondition';
import '@gugu/session-ui/styles/global';
import '@gugu/session-ui/theme/theme.css';
import '@gugu/session-ui/theme/semantic.css';
import '@gugu/session-ui/styles/base.css';
import '@/styles/tokens.css';
import '@renderer/index.css';
import '@/i18n/registerMessagingCatalog';

const hostRpc = vi.hoisted(() => ({ invoke: vi.fn(), eventOn: vi.fn(), toast: vi.fn() }));
vi.mock('@renderer/lib/machine-clients', () => ({
  // A 0.3.27 host: it draws the messages it holds in its timeline (`hostEmitsInserts`, #5917).
  machineClient: () => ({ api: { invoke: hostRpc.invoke, eventOn: hostRpc.eventOn, eventSend() {} }, hello: () => ({ appVersion: '0.3.27' }) }),
  machineEventOn: (_machine: string, channel: string, cb: (data: unknown) => void) => hostRpc.eventOn(channel, cb),
  machineLink: () => ({ state: () => 'open', onStateChange: () => () => {} }),
  machineLinkState: () => 'open', machineLinkHandingOff: () => false,
  reportMachineOutdated: () => {},
  onMachineReconnected: () => () => {}, subscribeMachineLink: () => () => {},
  onEachMachine: () => () => {}, closeMachineClient() {}, reconnectMachine() {}, machineLabel: () => 'fixture-remote',
  machineRuntime: () => { throw new Error('Runtime replicas are controlled at the service boundary'); },
  machineWireTransport: () => { throw new Error('Runtime replicas are controlled at the service boundary'); },
}));
vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: (value: unknown) => hostRpc.toast(value), dismissNotice: () => {} }));
Object.defineProperty(window, 'electronAPI', { configurable: true, value: {
  invoke: (...args: unknown[]) => hostRpc.invoke(...args), eventOn: (...args: unknown[]) => hostRpc.eventOn(...args),
  eventSend() {}, getPathForFile: () => '',
} });
const { AcpChatStore } = await import('@renderer/features/sessions/acp/acp-chat-store');
// app-state-ref is bound when app-state loads; this import loaded app-state only through modules that read the ref.
await import('@renderer/lib/stores/app-state');
const { hostTimeline } = await import('@renderer/features/sessions/acp/acp-chat-store.test-host');

function replica<T>(initial: T) {
  const box = observable.box(initial, { deep: false });
  const listeners = new Set<(next: T) => void>();
  return { current: () => box.get(), ready: Promise.resolve(), onGone: () => () => {},
    onChange(listener: (value: T) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    set(next: T) { runInAction(() => box.set(next)); for (const listener of listeners) listener(next); },
  };
}
function turn(id: string, itemId: string, text = '先前的工作'): TranscriptTurn {
  return { id, seq: 1, initiator: 'user', startedAt: Date.now() - 15_000,
    items: [{ kind: 'message', id: itemId, seq: 0, role: 'user', text }] };
}
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
const sameText = '好';
const cases = ['A-queue-first', 'A-active-first', 'B-life-first', 'B-active-first', 'direct-ack-first', 'direct-echo-first', 'B-mixed-legacy', 'B-durable-first-frame'] as const;

it.each(cases)('%s: record each actual paint boundary before Q starts', async (name) => {
  await page.viewport(1000, 800);
  await i18n.changeLanguage('zh-CN'); registerSessionLocaleResources();
  const sessionId = `frames-${name}-${crypto.randomUUID()}`;
  const deviceId = `frames-device-${name}`;
  machineRegistry.register(deviceId, [sessionId]);
  cleanup.push(() => machineRegistry.forgetMachine(deviceId));
  const events = new Map<string, Set<(value: unknown) => void>>();
  const rpcCalls: unknown[] = [];
  const queueCalls: SessionpageQueueAction[] = [];
  const held: Array<{ input: SessionInput; accept: () => void }> = [];
  const received: SessionInput[] = [];
  let life: LifeView = { sessionId, version: 1, kind: 'ready', stage: null, hold: null, failure: null,
    lastExit: null, nativeSession: null, pending: { count: 0, items: [] } };
  // The page's committed turns are the session's timeline, as this computer's host serves and pushes it.
  const timeline = hostTimeline();
  hostRpc.eventOn.mockImplementation((channel: string, cb: (data: unknown) => void) => {
    const followed = timeline.eventOn(channel, cb);
    if (followed) return followed;
    const set = events.get(channel) ?? new Set(); events.set(channel, set); set.add(cb); return () => { set.delete(cb); };
  });
  hostRpc.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
    rpcCalls.push({ channel, args });
    if (channel === 'sessions.lifeView') return life;
    if (channel === 'sessionTimeline.sessionSend') {
      const request = args[0] as { clientMessageId: string };
      const input = received.find(input => input.id === request.clientMessageId)!;
      return new Promise(resolve => held.push({ input, accept: () => resolve({ ok: true, value: { accepted: 'queued', clientMessageId: request.clientMessageId } }) }));
    }
    if (channel === 'sessionTimeline.sessionQueue') {
      const { action } = args[0] as { action: SessionpageQueueAction };
      queueCalls.push(action);
      changeHostQueue(action);
      return { ok: true, value: undefined };
    }
    if (channel === 'integrations.list') return [];
    return timeline.invoke(channel) ?? [];
  });
  // The host draws every row it holds in its timeline (#5882, `lifeInserts` placed by `InsertPlaces`, as live-feed.ts
  // `syncInserts`): the running turn with the rows placed in it, then the rows of their own nothing echoes yet.
  const places = new InsertPlaces();
  let shownActive: TranscriptTurn | null = null;
  // A running turn another replaces has ended: the host keeps it, drawn with what stands in it, as its record would.
  const endedTurns: TranscriptTurn[] = [];
  const drawTimeline = () => {
    places.hold(lifeInserts(life), shownActive);
    const held = places.list();
    const ended = endedTurns.filter(one => !historyTurns.some(turn => turn.id === one.id));
    const turns = [...historyTurns, ...ended, ...(shownActive ? [shownActive] : [])].map(one => drawnWith(one, held));
    const items = turns.flatMap(one => one.items);
    const own = held.filter(({ insert, place }) => !place && !echoOf(insert, items)).map(({ insert }) => insertTurn(insert));
    timeline.show([...turns, ...own], { lifecycle: shownActive ? 'working' : 'ready', activeTurnId: shownActive?.id ?? null,
      generating: shownActive !== null, backgroundCommandTaskIds: [], backgroundAgentCount: 0 });
  };
  const publish = () => { drawTimeline(); for (const [channel, listeners] of events) if (channel.includes('life')) for (const listener of listeners) listener(life); };
  type HostRow = LifeView['pending']['items'][number];
  const setRows = (items: readonly HostRow[]) => { life = { ...life, version: life.version + 1, pending: { count: items.length, items } }; publish(); };
  // The host's side of the queue, as `changeConversationQueue` routes it: its own waiting rows, else the runtime's queue.
  const changeHostQueue = (action: SessionpageQueueAction) => {
    const rows = life.pending.items;
    const hosted = (id: string) => rows.some(row => row.messageId === id);
    if (action.kind === 'reorder' && !action.ids.every(hosted)) { void session.changeQueuePromptOrder(action.ids); return; }
    if (action.kind === 'reorder') {
      const order = action.ids.map(id => rows.find(row => row.messageId === id)!);
      let next = 0;
      setRows(rows.map(row => action.ids.includes(row.messageId) ? order[next++]! : row));
    } else if (action.kind === 'delete') setRows(rows.filter(row => row.messageId !== action.id));
    else if (action.kind === 'edit') setRows(rows.map(row => row.messageId !== action.id ? row : (() => {
      const { queueEdit: _old, ...rest } = row;
      return { ...rest, text: action.text, preview: action.text, ...(action.queueEdit ? { queueEdit: action.queueEdit } : {}) };
    })()));
    else if (action.kind === 'send-now') setRows(rows.map(row => row.messageId === action.id ? { ...row, state: 'dispatching' as const } : row));
  };

  const busy = name.startsWith('B-');
  const direct = name.startsWith('direct-');
  const foreground = turn('foreground-A', 'foreground-A:user', busy ? sameText : '先前的工作');
  const firstSame = { ...turn('previous-same', 'previous-same:user', sameText), endedAt: Date.now() - 14_000, outcome: { kind: 'done' as const } };
  let historyTurns: TranscriptTurn[] = [];
  const readyState = { lifecycle: 'ready', activeTurnId: null, queuedPrompts: [], pendingPermissions: [], isGenerating: false,
    backgroundAgentCount: 0, backgroundCommandCount: 0, lastTurnOutcome: 'none', lastStopReason: null, canSubmit: true, canCancel: false };
  const session = {
    activeTurn: replica<TranscriptTurn | null>(null),
    sessionState: replica({ ...readyState, ...(busy ? { lifecycle: 'working', activeTurnId: foreground.id, isGenerating: true } : {}) }),
    agents: replica([]), config: replica({}), plan: replica(null), terminals: replica([]), draft: replica(null),
    canSyncDraft: () => true, onDraftSyncReady: () => () => {}, cancelTurn: vi.fn(async () => ({ success: true, data: undefined })),
    setPromptDraft: async () => ({ success: true, data: undefined }),
    changeQueuePromptOrder: vi.fn(async (ids: string[]): Promise<{ success: true; data: undefined }> => {
      const current = session.sessionState.current();
      session.sessionState.set({ ...current, queuedPrompts: ids.map(id => current.queuedPrompts.find(input => (input as { id: string }).id === id)) } as never);
      return { success: true, data: undefined };
    }),
    getHistory: async () => ({ success: true, data: { turns: historyTurns, count: historyTurns.length,
      nextCursor: null, cursor: { epoch: 'fixture', seq: 0 }, reset: false } }), dispose() {},
  };
  // The host shows its runtime's running turn on the timeline, with the runtime's word on which turn runs
  // (`TimelineRuntime`), as it does on its own replica: the page draws only the timeline.
  const running = (active: TranscriptTurn | null) => {
    session.activeTurn.set(active);
    if (shownActive && shownActive.id !== active?.id) { endedTurns.push(shownActive); places.ended(shownActive); }
    shownActive = active;
    drawTimeline();
  };
  const store = new AcpChatStore(sessionId, 'frames-project');
  cleanup.push(() => store.dispose());
  const internals = store as unknown as { session: unknown; _subscribeLiveSession(session: unknown): void; _drawLifeHead(view: LifeView | null): void };
  runInAction(() => { internals.session = session; store.historyLoading = false; });
  const opening = store as unknown as { _historyGeneration: number; _openHistory(generation: number): Promise<void> };
  await opening._openHistory(opening._historyGeneration);
  internals._subscribeLiveSession(session);

  let current = true;
  const own = outboxState();
  const durable = openOutboxStorage();
  let releasePersistence!: () => void;
  const persistenceGate = new Promise<void>(resolve => { releasePersistence = resolve; });
  if (name !== 'B-durable-first-frame') releasePersistence();
  // The real outbox over the real IndexedDB table; a gated disk shows nothing is drawn before it is durable.
  const storage: OutboxStorage = { ...durable, write: async (...args) => { await persistenceGate; await durable.write(...args); } };
  const accountId = `frames-account-${crypto.randomUUID()}`;
  const installed = installSessionInputOutbox({ accountId, storage, valid: () => current, send: async input => {
    received.push(input);
    // Transport boundary only: held composer entries must never reach this callback.
    const result = await rpcOn(input.deviceId).sessionTimeline.sessionSend({ conversationId: input.sessionId,
      text: input.text, clientMessageId: input.id });
    if (!result.ok) throw new Error(result.error.message);
    if (result.value.clientMessageId !== input.id) throw new Error('Unexpected host input receipt');
  } });
  /** What used to be a flush: everything waiting goes now. */
  const kick = async () => { await retrySessionInputs(); await new Promise(resolve => setTimeout(resolve, 0)); };
  cleanup.push(async () => {
    current = false;
    releasePersistence();
    for (const pending of held.splice(0)) pending.accept();
    const ids = installed.outbox.items().map(item => item.id);
    installed.dispose();
    await durable.write(accountId, [], ids);
  });
  // Exact production bootstrap observation wiring, without _open (runtime/network bootstrap is outside this component fixture).
  cleanup.push(reaction(() => [sessionLifeView(sessionId), store.transcriptRevision, store.historyLoading] as const,
    ([view]) => internals._drawLifeHead(view), { fireImmediately: true }));
  cleanup.push(subscribeSessionInputs(() => internals._drawLifeHead(sessionLifeView(sessionId))));
  await until('real Life mirror receives ready', () => sessionLifeView(sessionId)?.version === 1);

  const host = document.createElement('div'); host.className = `gugu-skin emlight ${nativeComposerAppearance} ${nativeChatAppearance}`;
  host.style.cssText = 'position:fixed;inset:0;width:1000px;height:800px'; document.body.append(host);
  const view = createChatView({ parent: host, context: store.chatContext, state: store.chatState,
    composer: 'slot', stickToBottom: true });
  store.bindView(view);
  cleanup.push(() => store.bindView(null));
  store.chatContext.setLayout({ preset: 'double', userGutter: 0, agentConversation: true });
  cleanup.push(() => { view.dispose(); host.remove(); });
  const composerRoot = createRoot(view.composerSlot!);
  const editorApiRef = createRef<PromptEditorRef>();
  cleanup.push(() => composerRoot.unmount());
  const Compose = observer(() => {
    const currentLife = sessionLifeView(sessionId);
    const t = i18n.getFixedT('zh-CN', 'session');
    const submit = async (text: string) => {
      await store.submitPrompt(text);
      flushSync(() => { if (editorApiRef.current?.getText() === text) editorApiRef.current.clear(); });
    };
    return <MessageProvider locale="zh-CN" translate={(key, values) => t(key, { ...values, interpolation: { prefix: '{', suffix: '}' } })}>
      <SessionInputQueue sessionId={sessionId} waitingForConnection
        inTranscript={[...(store.transcriptPendingId ? [store.transcriptPendingId] : []), ...currentLife?.pending.items.map(row => row.messageId) ?? []]} />
      <ChatComposer isWorking={store.affordances.isWorking} canSubmit queuedPrompts={store.queuedPrompts}
        editorApiRef={editorApiRef} editorOptions={{ clearOnSubmit: false }}
        onSubmit={submit} onSubmitWhileWorking={submit} onStop={() => store.stop()}
        onInputChange={text => store.setDraftText(text)}
        queuedPromptEdit={store.queuedPromptEdit}
        onBeginEditQueuedPrompt={id => { void store.beginQueuedPromptEdit(id); }}
        onChangeQueuedPromptEdit={text => store.changeQueuedPromptEdit(text)}
        onFinishQueuedPromptEdit={text => { void store.finishQueuedPromptEdit(text); }}
        onEditQueuedPrompt={(id, text) => { void store.editQueuedPrompt(id, text); }}
        onDeleteQueuedPrompt={id => store.deleteQueuedPrompt(id)}
        onReorderQueuedPrompts={ids => store.reorderQueuedPrompts(ids)}
        onSendQueuedPromptNow={id => store.sendQueuedPromptNow(id)} />
    </MessageProvider>;
  });
  composerRoot.render(<Compose />);
  await until('real prompt editor mounts', () => host.querySelector('[data-testid="prompt-editor"]') != null);

  const trace: Array<Record<string, unknown>> = [];
  let q: SessionInput | undefined;
  let qStarted = false;
  let nativeUserId = 'native-Q-user';
  let phase = direct ? 'first-same-text-input' : 'main';
  let frameSerial = 0;
  const runtimeQueueId = 'runtime-Q';
  function visible(element: Element): boolean {
    const rect = element.getBoundingClientRect(); const css = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && css.display !== 'none' && css.visibility !== 'hidden'
      && rect.bottom > 0 && rect.top < innerHeight;
  }
  let eventLabel = 'mounted-before-send';
  let recording = true;
  let rafToken = 0;
  const recordFrame = () => {
      const knownQ = q ?? own.rows[0] ?? received[0];
      const ids = knownQ ? [knownQ.id, runtimeQueueId, nativeUserId] : [];
      const body = [...host.querySelectorAll<HTMLElement>('[data-agent-conversation-message]')]
        .filter(el => ids.includes(el.dataset.agentConversationMessage!));
      const tray = [...host.querySelectorAll<HTMLElement>('[data-native-input-id]')]
        .filter(el => ids.includes(el.dataset.nativeInputId!));
      const band = [...host.querySelectorAll<HTMLElement>('[data-queued-prompt-id]')]
        .filter(el => ids.includes(el.dataset.queuedPromptId!));
      const geometry = (els: HTMLElement[]) => els.map(el => ({ id: el.dataset.agentConversationMessage ?? el.dataset.nativeInputId ?? el.dataset.queuedPromptId,
        visible: visible(el), rect: el.getBoundingClientRect().toJSON() }));
      const frame = { case: name, phase, label: eventLabel, frame: ++frameSerial, raf: performance.now(), qId: knownQ?.id ?? null, qStarted,
        bodyQ: body.filter(visible).length, queueQ: [...tray, ...band].filter(visible).length,
        body: geometry(body), tray: geometry(tray), band: geometry(band),
        outbox: own.rows.map(row => ({ id: row.id, queued: row.queued })),
        life: { version: sessionLifeView(sessionId)?.version, pending: sessionLifeView(sessionId)?.pending.items.map(row => ({ id: row.messageId, state: row.state })) },
        active: store.chatState.transcript.state.activeTurnSnapshot?.id ?? null,
        pending: store.chatState.session.state.pendingPrompt,
        transcriptPendingId: store.transcriptPendingId,
        runtimeQueue: store.queuedPrompts.map(row => row.id), committedIds: store.chatState.transcript.state.committedTurns.map(turn => turn.id) };
      trace.push(frame);
    if (recording) rafToken = requestAnimationFrame(recordFrame);
  };
  rafToken = requestAnimationFrame(recordFrame);
  cleanup.push(() => { recording = false; cancelAnimationFrame(rafToken); });
  async function paint(label: string) {
    eventLabel = label;
    // Measurement barriers only; a continuous recorder covers ALL RAFs, including screenshot/RPC gaps.
    // No product timer, suppressed frame, CSS hiding, fake timer or text-based matching is used.
    for (let step = 0; step < 2; step++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    // The continuous recorder includes every actual RAF; no sleep, hidden frame or screenshot barrier.
  }
  async function send() {
    eventLabel = 'editor-submit';
    const input = page.getByTestId('prompt-editor');
    await input.click(); await input.fill(sameText); await userEvent.keyboard('{Enter}');
    if (name === 'B-durable-first-frame') {
      await paint('persistence-not-committed');
      expect(own.rows).toEqual([]);
      expect(editorApiRef.current?.getText(), 'the draft stays visible while its durable row is not committed').toBe(sameText);
      expect(received).toEqual([]);
      releasePersistence();
    }
    await until('production outbox persists the input', () => own.rows.some(row => row.sessionId === sessionId));
    q = own.rows[0];
    // Every input goes to its host at once, busy or not.
    await until('the input reaches host RPC', () => received.some(input => input.id === q!.id));
    await paint('sender-enqueued');
  }
  async function lifeRow(state: 'queued' | 'accepted') {
    eventLabel = `life-${state}-inject`;
    life = { ...life, version: life.version + 1, pending: { count: 1, items: [{ seq: 1, messageId: q!.id,
      kind: 'session-direct', state, failure: null, preview: q!.text, text: q!.text }] } };
    // Actual production Life event handler is registered through onMachineEvent; the host draws the row in its timeline too.
    publish();
    await until('Life event version consumed', () => sessionLifeView(sessionId)?.version === life.version);
    await paint(`life-${state}`);
  }
  /** The host holds it as a waiting row (the agent works). */
  async function hostWaits(input: SessionInput) {
    eventLabel = 'life-waiting-inject';
    setRows([...life.pending.items, { seq: life.pending.items.length + 1, messageId: input.id, kind: 'session-direct', state: 'queued', waits: true,
      failure: null, preview: input.text, text: input.text }]);
    await until('Life event version consumed', () => sessionLifeView(sessionId)?.version === life.version);
    await paint('life-waiting');
  }
  async function accept() {
    eventLabel = 'rpc-accept-inject';
    held.shift()!.accept();
    await until('host ack removes only sender custody', () => !own.rows.some(row => row.id === q!.id));
    await paint('rpc-accepted-queued');
  }
  async function queueEvent() {
    eventLabel = 'runtime-queue-inject';
    session.sessionState.set({ ...session.sessionState.current(), lifecycle: 'working', activeTurnId: foreground.id, isGenerating: true,
      queuedPrompts: [{ id: runtimeQueueId, clientMessageId: q!.id, text: q!.text, origin: 'manual', createdAt: Date.now(), updatedAt: Date.now(), attachments: [] }] } as never);
    await paint('runtime-queue-Q');
  }
  async function activeA() { eventLabel = 'active-A-inject'; running(foreground); await paint('active-A'); }
  async function nativeQ(turnId = 'native-Q-turn', itemId = 'native-Q-user') {
    eventLabel = 'native-Q-inject';
    qStarted = true; nativeUserId = itemId;
    // Native ID intentionally differs from client ID, as the unmodified d5 runtime does.
    const native = turn(turnId, itemId, q!.text);
    const user = native.items[0];
    if (user?.kind !== 'message' || user.role !== 'user') throw new Error('Fixture user message is missing');
    native.items[0] = { ...user, _meta: { guguClientMessageId: q!.id } };
    running({ ...native, seq: turnId === 'previous-same' ? 0 : 1, startedAt: q!.createdAt - 5_000 });
    session.sessionState.set({ ...session.sessionState.current(), lifecycle: 'working', activeTurnId: turnId, isGenerating: true, queuedPrompts: [] });
    await paint('native-Q-started');
  }
  if (direct) {
    // Generate the earlier same-text message through the SAME real editor/outbox, then commit it.
    // The second submit carries the same words; only its own id may claim an echo, never the first one's.
    await send(); await lifeRow('accepted'); await accept();
    await nativeQ('previous-same', 'previous-same:user');
    historyTurns = [{ ...session.activeTurn.current()!, endedAt: Date.now(), outcome: { kind: 'done' } }];
    eventLabel = 'first-turn-commit-inject';
    running(null); session.sessionState.set(readyState);
    await until('first real input is committed history', () => store.chatState.transcript.state.committedTurns.some(turn => turn.id === firstSame.id));
    await paint('first-turn-committed');
    life = { ...life, version: life.version + 1, pending: { count: 0, items: [] } };
    publish();
    await paint('first-input-released');
    await kick();
    trace.length = 0; received.length = 0; q = undefined; qStarted = false;
    phase = 'second-same-text-input'; nativeUserId = 'native-Q-user';
  }
  await send();
  if (direct) {
    expect(q!.queued).toBe(false);
    if (name === 'direct-ack-first') { await lifeRow('queued'); await accept(); await lifeRow('accepted'); await nativeQ(); }
    else { await nativeQ(); await lifeRow('accepted'); await accept(); }
  } else if (busy) {
    expect(q!.queued).toBe(true);
    const queuedFramesStart = trace.findIndex(frame => frame.qId && frame.queueQ === 1);
    expect(queuedFramesStart, 'its sender copy is in the queue from its first frame').toBeGreaterThanOrEqual(0);
    const firstQueueRect = (trace[queuedFramesStart].band as Array<{ rect: { y: number } }>)[0].rect;
    if (name === 'B-active-first') await activeA();
    await hostWaits(q!);
    await accept();
    if (name === 'B-life-first' || name === 'B-durable-first-frame') await activeA();
    const heldFrames = trace.slice(queuedFramesStart);
    expect(heldFrames.every(frame => frame.bodyQ === 0 && frame.queueQ === 1), 'the sender copy hands over to the host row in place').toBe(true);
    expect(heldFrames.every(frame => (frame.band as Array<{ rect: { y: number } }>)[0].rect.y === firstQueueRect.y)).toBe(true);
    const takeIn = async (text: string) => {
      await until('the input reaches host RPC', () => received.some(input => input.text === text));
      const input = received.find(row => row.text === text)!;
      await hostWaits(input); await accept();
      return input;
    };
    if (name === 'B-mixed-legacy') {
      phase = 'legacy-upgrade-order';
      session.sessionState.set({ ...session.sessionState.current(), queuedPrompts: ['legacy-1', 'legacy-2'].map(id => ({
        id, text: id, origin: 'manual', createdAt: 1, updatedAt: 1, attachments: [],
      })) } as never);
      const editor = page.getByTestId('prompt-editor');
      await editor.fill('another local input'); await userEvent.keyboard('{Enter}');
      const second = await takeIn('another local input');
      await until('both host rows are in the queue', () => store.queuedPrompts.length === 4);
      const queueRow = (id: string) => host.querySelector<HTMLElement>(`[data-queued-prompt-id="${id}"]`)!;
      const drag = async (from: string, to: string) => userEvent.dragAndDrop(queueRow(from).querySelector<HTMLButtonElement>('button[draggable]')!, queueRow(to));
      await drag('legacy-2', 'legacy-1');
      await until('legacy reorder reaches its runtime through the host', () => session.changeQueuePromptOrder.mock.calls.length === 1);
      expect(session.changeQueuePromptOrder).toHaveBeenCalledWith(['legacy-2', 'legacy-1']);
      await drag(second.id, q!.id);
      const expected = ['legacy-2', 'legacy-1', second.id, q!.id];
      await until('the host reorders its own rows', () => store.queuedPrompts.map(input => input.id).join() === expected.join());
      expect(queueCalls).toEqual([{ kind: 'reorder', ids: ['legacy-2', 'legacy-1'] }, { kind: 'reorder', ids: [second.id, q!.id] }]);
      const toasts = hostRpc.toast.mock.calls.length;
      await drag(q!.id, 'legacy-1'); await paint('cross-owner-drop-returns-to-original-slot');
      expect(store.queuedPrompts.map(input => input.id)).toEqual(expected);
      expect(queueCalls).toHaveLength(2);
      expect(hostRpc.toast.mock.calls.length).toBe(toasts);
      recording = false; cancelAnimationFrame(rafToken);
      return;
    }
    let sentNow = false;
    if (name === 'B-life-first') {
      phase = 'queue-actions';
      const input = page.getByTestId('prompt-editor');
      for (const text of ['second queued', 'third queued']) {
        await input.fill(text); await userEvent.keyboard('{Enter}');
        await takeIn(text);
      }
      const second = received.find(row => row.text === 'second queued')!;
      const third = received.find(row => row.text === 'third queued')!;
      const hostRow = (id: string) => life.pending.items.find(row => row.messageId === id);
      const queueRow = (id: string) => host.querySelector<HTMLElement>(`[data-queued-prompt-id="${id}"]`)!;
      const action = (id: string, title: string) => [...queueRow(id).querySelectorAll<HTMLButtonElement>('button')]
        .find(button => button.title === title)!;
      const t = i18n.getFixedT('zh-CN', 'session');
      await input.fill('保留的草稿');
      const edit = [...queueRow(q!.id).querySelectorAll<HTMLButtonElement>('button')]
        .find(button => button.getAttribute('aria-label')?.startsWith('编辑'))!;
      await userEvent.click(edit);
      await until('edit reserves the host row', () => !!hostRow(q!.id)?.queueEdit);
      // The reservation can publish before the store clears pending, while the composer still drops edits.
      // Wait for the rendered editor to accept input before selecting through its keymap.
      await until('the composer has opened the entry for editing', () => {
        const cancel = [...view.composerSlot!.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === t('common.cancel'));
        const editor = input.element();
        return !!cancel && !cancel.disabled && editor.getAttribute('aria-disabled') === 'false' && document.activeElement === editor
          && editorApiRef.current?.getText() === q!.text && !store.queuedPromptEdit?.pending;
      });
      // fill() selects only the DOM; deferred focus reconciliation can restore the model's old caret.
      // Mod-a updates ProseMirror's selection too, so subsequent focus work preserves the replacement.
      await userEvent.keyboard('{ControlOrMeta>}a{/ControlOrMeta}');
      await userEvent.keyboard('edited queued input');
      await until('the queued editor and its controlled state contain the edit', () => editorApiRef.current?.getText() === 'edited queued input'
        && store.queuedPromptEdit?.text === 'edited queued input' && !store.queuedPromptEdit.pending);
      await userEvent.keyboard('{Enter}');
      await until('the same queued identity has the saved text', () => ({
        row: hostRow(q!.id), editor: editorApiRef.current?.getText(), edit: store.queuedPromptEdit,
      }), ({ row }) => row?.text === 'edited queued input' && !row.queueEdit);
      expect(store.draftText).toBe('保留的草稿');
      await userEvent.dragAndDrop(queueRow(third.id).querySelector<HTMLButtonElement>('button[draggable]')!, queueRow(second.id));
      await until('drag changes the host order', () => life.pending.items.map(row => row.messageId).join() === [q!.id, third.id, second.id].join());
      await userEvent.click(action(second.id, t('composer.deleteQueuedPrompt')));
      await until('delete removes only the selected host row', () => !hostRow(second.id));
      await userEvent.click(action(q!.id, t('composer.sendNowCancelsTurn')));
      await until('send now reaches the host', () => queueCalls.some(call => call.kind === 'send-now' && call.id === q!.id));
      expect(queueCalls.at(-1)).toEqual({ kind: 'send-now', id: q!.id });
      expect(hostRow(third.id)?.state).toBe('queued');
      q = { ...q!, text: 'edited queued input' };
      sentNow = true;
    }
    historyTurns = [{ ...foreground, outcome: { kind: 'done' }, endedAt: Date.now() }];
    running(null); session.sessionState.set(readyState);
    await until('foreground completion is in real history', () => store.chatState.transcript.state.committedTurns.some(turn => turn.id === foreground.id));
    // The agent is idle: the host sends its head (or the one sent now) and the runtime takes it.
    if (!sentNow) await lifeRow('queued');
    await lifeRow('accepted'); await nativeQ();
  } else {
    expect(q!.queued).toBe(false);
    if (name === 'A-active-first') await activeA();
    await lifeRow('queued');
    if (name === 'A-queue-first') { await queueEvent(); await activeA(); }
    else await queueEvent();
    await accept(); await lifeRow('accepted'); await nativeQ();
  }
  recording = false; cancelAnimationFrame(rafToken);
  const preStart = trace.filter(frame => !frame.qStarted && frame.qId);
  if (busy) {
    const first = trace.findIndex(frame => frame.queueQ === 1);
    expect(trace.slice(first).every(frame => Number(frame.bodyQ) + Number(frame.queueQ) === 1),
      'the queue entry and the transcript have one visible owner on every frame').toBe(true);
  }
  const violations = busy ? [] : preStart.slice(preStart.findIndex(frame => frame.bodyQ === 1)).filter(frame => frame.bodyQ !== 1 || frame.queueQ !== 0);
  expect(trace.at(-1)?.bodyQ, 'one native message after Q starts').toBe(1);
  expect(trace.at(-1)?.queueQ, 'no queue copy after Q starts').toBe(0);
  if (direct) {
    const firstVisible = preStart.findIndex(frame => frame.bodyQ === 1);
    expect(firstVisible, 'ordinary placeholder is drawn before any host event').toBeGreaterThanOrEqual(0);
    expect(preStart.slice(firstVisible).every(frame => frame.bodyQ === 1 && frame.queueQ === 0), 'ordinary row stays in body from its first visible frame until native turn').toBe(true);
    const before = preStart[firstVisible].body as Array<{ rect: { x: number; y: number } }>;
    const after = trace.at(-1)!.body as Array<{ rect: { x: number; y: number } }>;
    expect({ x: after[0].rect.x, y: after[0].rect.y }, 'ordinary native takeover preserves the row position').toEqual({ x: before[0].rect.x, y: before[0].rect.y });
    expect(store.chatState.session.state.pendingPrompt, 'native echo consumes the ordinary placeholder').toBeNull();
  } else {
    expect(violations, 'an already-sent input never becomes a composer queue entry').toEqual([]);
  }
});
