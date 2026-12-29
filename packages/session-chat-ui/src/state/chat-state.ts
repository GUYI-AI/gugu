import type { TerminalState } from '@gugu/session-core/acp/client';
/**
 * ChatState — per-conversation, width-independent state.
 *
 * Holds the transcript (history + active turn), parse caches, and all
 * per-conversation view state that must survive view dispose/recreate
 * (e.g. tab switches):
 *
 *   viewState       — collapse map (inverted semantics: true = expanded)
 *   expandedUserId  — the single expanded user message card id
 *   scroll          — declarative scroll intent (ScrollMode: tail|anchor(edge))
 *   heightmap       — Map<unitId, measuredHeight> keyed by RenderUnit.id
 *                     (stable "${itemId}#self"). lastWidth is the container
 *                     width at snapshot time; used by ChatRoot to decide
 *                     whether seeded heights are pixel-accurate or estimates.
 *
 * Lives under a `createRoot` so it persists across ChatView mounts:
 * disposing a view does NOT dispose the state, so re-attaching a view
 * reuses Block object identities and warm WeakMap measurement caches.
 *
 * Lifetime: per conversation. Dispose when the conversation is closed.
 *
 * Usage:
 *   const state = createChatState(ctx);
 *   state.transcript.history.seed(items);
 *   const view = createChatView({ context: ctx, state, parent });
 *   // ... later, on conversation close:
 *   state.dispose();
 *
 * Note: scroll is per-viewport in semantics. If two views ever attached to
 * the same ChatState simultaneously they would contend for scroll. Today
 * there is exactly one view per conversation (ChatRoot is keyed by
 * conversationId in AcpChatPanel) — this assumption is intentional.
 */

import { batch, createComputed, createMemo, createRoot, createSignal } from 'solid-js';
import { createStore } from 'solid-js/store';
import type { BackgroundCommandEntry } from '@session-chat/lib/background-command-roster';
import type { SubagentRosterEntry } from '@session-chat/lib/subagent-roster';
import type { ChatContext } from '../chat-context';
import { createParseCaches } from '../core/caches';
import type { ParseCaches } from '../core/caches';
import type {
  AcpPermissionRequest,
  SessionPlans,
  SessionCondition,
  TranscriptTurn,
} from '../model';
import { createTranscript } from './transcript';
import { inputShown } from './pending-prompt';
import type { DeliveryMessagePresentation } from './delivery-presentation';
import type { TranscriptApi } from './transcript';
import { createViewState } from './view-state';
import type { ViewState } from './view-state';
export type { ScrollMode } from './scroll-mode';
export { tailMode, pinTopMode } from './scroll-mode';

// ScrollMode type and helpers live in scroll-mode.ts (re-exported above)
// so unit tests can import them without pulling in DOM-dependent parse caches.
import type { ScrollMode } from './scroll-mode';

/**
 * Per-conversation heightmap snapshot.
 *
 * Keys are stable `RenderUnit.id` values ("${itemId}#${key}", today always
 * "${itemId}#self" since every ChatItem maps to exactly one RenderUnit).
 * Values are measured row heights in pixels from the most recent view mount.
 *
 * `lastWidth` is the container width (px) when the snapshot was written.
 * ChatRoot uses it to decide whether to seed heights as pixel-accurate (same
 * width → no scrollbar drift) or as best-effort estimates (width changed →
 * anchor-based restore corrects position without drift).
 */
export type HeightmapStore = {
  /** Return the last-measured height for a unit id, or undefined on cache miss. */
  get(unitId: string): number | undefined;
  /** Bulk-write a set of unitId → height entries from a ChatRoot dispose snapshot. */
  setAll(entries: Iterable<[unitId: string, height: number]>): void;
  /** The container width when the most recent snapshot was taken. 0 = not set. */
  lastWidth: number;
};

export type ChatSessionState = {
  readonly state: ChatSessionSnapshot;
  setPermissions(permissions: readonly AcpPermissionRequest[]): void;
  setPlan(plan: SessionPlans | null): void;
  setPendingPrompt(prompt: PendingPrompt | null): void;
  setNativePublicationFailures(ids: readonly string[]): void;
  setPendingMessages(messages: readonly PendingPrompt[]): void;
  setTerminals(terminals: readonly TerminalState[]): void;
  setGenerating(generating: boolean): void;
  setRetrying(retry: TurnRetry | null): void;
  /**
   * The host's one word for whether the turn it draws next is still starting, and at which phase: its agent's lifecycle
   * is not working yet. The live line reads it once no input copy carries the phase (the turn holds the input), as the
   * host's composer reads the same value (gugu-dev#2316). null when it is not starting; a host that never says leaves it
   * null.
   */
  setTurnStarting(starting: PendingPrompt['starting'] | null): void;
  /** 写这条会话此刻的状态；null = 没有条件要说。 */
  setCondition(condition: SessionCondition | null): void;
  /**
   * 此刻还在跑的后台任务(宿主按花名册算好、滤掉人按过 × 的);没有就给空的。
   * 转录把它画成列表末尾的一行,见 `BackgroundTasksItem`。
   */
  setBackgroundTasks(sessions: BackgroundTasks): void;
  publishDeliveredMessages(updates: ReadonlyMap<string, DeliveryMessagePresentation>): void;
  /** The host's drawn size of one sent message's MessageBody slot (`onMessageBodyMount`); rows re-measure with it. */
  setBodySize(messageId: string, size: BodySize): void;
  /** What the host read of a chat file a message links (`onFileLinksShown`), each time it changes: its pills are built with it. */
  setFileReading(href: string, reading: FileReading): void;
  /** What the host read of a quoted message that is not in this transcript (`onQuoteLineMount`'s `messageId`), each time it changes. */
  setQuotedMessage(messageId: string, message: QuotedMessage): void;
};

/**
 * A quoted message as the host read it: its sender (the name as the reader sees it, and the address) and its words,
 * `gone` when it was retracted. `null`: the reader cannot read it (no access, or the read failed).
 */
export type QuotedMessage = { from: string | null; fromId: string | null; content: string; gone: boolean } | null;

/** A MessageBody as the host drew it, in px. */
export type BodySize = { width: number; height: number };
export type { FileReading } from '../core/markdown/to-html';
import type { FileReading } from '../core/markdown/to-html';

export type ChatSessionSnapshot = {
  readonly permissions: readonly AcpPermissionRequest[];
  readonly plan: SessionPlans | null;
  readonly pendingToolCallIds: Set<string>;
  readonly pendingPrompt: PendingPrompt | null;
  readonly nativePublicationFailures?: ReadonlySet<string>;
  readonly pendingMessages: readonly PendingPrompt[];
  /**
   * 会话还在忙(#4981):在流式、agent 自发的 cycle 没收口、或还有后台子智能体在跑。
   * 与宿主上停止键亮不亮是**同一个**读数(runtime 的 `isGenerating`)。转录靠它判
   * 「跑完了没」—— 跑完之前没有哪一段算最终回复,也就没有哪一段该有复制按钮。
   */
  readonly generating: boolean;
  readonly retrying: TurnRetry | null;
  /** See `setTurnStarting`. */
  readonly turnStarting: PendingPrompt['starting'] | null;
  /**
   * 这条会话此刻的状态（引擎没装 / 要登录 / 连接断了 …），没有就是 null。
   * 由宿主写；转录把它画成列表末尾的一行。❌ 它不是历史，见 `SessionConditionItem` 抬头。
   */
  readonly condition: SessionCondition | null;
  /** 见 `setBackgroundTasks`。 */
  readonly backgroundTasks: BackgroundTasks;
  deliveredMessage(id: string): DeliveryMessagePresentation | undefined;
  /** Last drawn size of a sent message's slot; kept with the conversation so a remounted view measures it at once. */
  bodySize(messageId: string): BodySize | undefined;
  /** What the host read of the chat files messages link, by link; kept with the conversation like `bodySize`. */
  readonly fileReadings: ReadonlyMap<string, FileReading>;
  /** What the host read of a quoted message (`setQuotedMessage`); `undefined` until it has read it. */
  quotedMessage(messageId: string): QuotedMessage | undefined;
  terminalSnapshot(terminalId: string): TerminalState | null;
};

export type { PendingPrompt } from './pending-prompt';
import type { PendingPrompt } from './pending-prompt';

type LiveReadable<T> = {
  getSnapshot(): T | null | undefined;
  subscribe(listener: () => void): () => void;
};

export type ConnectSessionSource = {
  /**
   * The running turn, when the caller draws it from this live source. A caller that draws the whole transcript from
   * elsewhere (the session page from its timeline) leaves it out and sets `transcript.activeTurn` itself.
   */
  activeTurn?: LiveReadable<TranscriptTurn | null>;
  plan: LiveReadable<SessionPlans | null>;
  sessionState: LiveReadable<{
    pendingPermissions: readonly AcpPermissionRequest[];
    /** runtime 投影出来的忙态(见 session-runtime machine `projectSessionState`)。 */
    isGenerating?: boolean;
    activeTurnId?: string | null;
    retrying?: { since: number } | null;
  }>;
  terminals?: LiveReadable<readonly TerminalState[]>;
};

export type ConnectSessionOptions = {
  /**
   * 一轮讲完时调用。**必填**：一轮提交后 `activeTurn` 上保留着最后一帧（见 syncActiveTurn），
   * 而交还这一帧的唯一路径就是这个回调（调用方对完账后清）。设成可选就等于允许某个调用方
   * 让最后一轮永远压在已提交内容上面 —— 让编译器替这条约束把关。
   */
  onTurnCommitted: () => void;
};

export type ChatState = {
  /** Reactive transcript (history + active turn + turn status). */
  readonly transcript: TranscriptApi;
  /** Per-messageId parse caches. Stable Block identities enable WeakMap hits. */
  readonly parseCaches: ParseCaches;
  /**
   * Conversation URI passed to `createChatState`. Forwarded to
   * `MentionProvider.resolve` so a global provider can scope resolution to the
   * correct project or worktree.
   */
  readonly uri: string | undefined;

  // ── Per-conversation view state (persists across view remounts) ──────────

  /**
   * Collapse/expand state for collapsible rows.
   * Lives here (not in ChatRoot) so it survives tab switches.
   */
  readonly viewState: ViewState;

  /** Reactive session-level slices resolved by row renderers. */
  readonly session: ChatSessionState;

  /**
   * The id of the single currently-expanded user message card, or null.
   * Persisted here so re-mounting a view restores the expansion.
   */
  readonly expandedUserId: {
    get(): string | null;
    set(id: string | null): void;
  };

  /**
   * Declarative scroll intent. Written by ChatRoot's readPhase (user scroll)
   * and by the host via view.setScrollMode(); read by ChatRoot on mount/swap
   * to restore position without DOM geometry reads.
   */
  readonly scroll: {
    get(): ScrollMode;
    set(mode: ScrollMode): void;
  };

  /**
   * Measured row heights keyed by RenderUnit.id. Written by ChatRoot on
   * dispose; used to seed the Virtualizer on the next mount to avoid
   * scrollbar drift.
   */
  readonly heightmap: HeightmapStore;

  /**
   * Dispose the state's reactive root and all parse caches.
   * Call when the conversation is permanently closed (not just hidden).
   */
  dispose(): void;
};

export type ChatStateOptions = {
  /**
   * Conversation URI — passed as the second argument to
   * `MentionProvider.resolve(token, uri)` so the global provider can scope
   * resolution to the correct project or worktree.
   */
  uri?: string;
};

// ── createChatState ───────────────────────────────────────────────────────────

/**
 * Create a ChatState for a conversation.
 *
 * The state owns a `createRoot` so transcript signals, parse caches, and
 * per-conversation view state survive across view mounts/unmounts. Multiple
 * views can attach to the same state simultaneously (though only one view per
 * conversation is expected today — see scroll note above).
 *
 * @param ctx  - Shared ChatContext (provides highlighter, caches, theme).
 * @param opts - Optional per-conversation options (e.g. `uri`).
 */
export function createChatState(ctx: ChatContext, opts?: ChatStateOptions): ChatState {
  let transcript!: TranscriptApi;
  let parseCaches!: ParseCaches;
  let viewState!: ViewState;
  let session!: ChatSessionState;
  let getExpandedUserId!: () => string | null;
  let setExpandedUserId!: (id: string | null) => void;
  let disposeRoot!: () => void;

  createRoot((dispose) => {
    disposeRoot = dispose;
    transcript = createTranscript(ctx.folderFileSize);
    parseCaches = createParseCaches(ctx.mentionProvider, opts?.uri,
      () => ({ readings: session.state.fileReadings, unreadable: ctx.translate('transcript.fileUnavailable') }));
    // Track membership only. Text updates within a row keep its streaming prefix.
    createComputed(() => {
      const active = transcript.state.activeTurnSnapshot;
      parseCaches.retainStreams(new Set(active?.items.map(item => item.id)));
    });
    viewState = createViewState();
    [getExpandedUserId, setExpandedUserId] = createSignal<string | null>(null);
    session = createSessionState(transcript);
  });

  // Scroll mode — plain mutable value; not reactive (ChatRoot reads it once on
  // mount/swap, writes it via setAnchor in readPhase and host calls). No signal.
  let scrollMode: ScrollMode = { kind: 'tail' };

  // Heightmap — plain Map keyed by RenderUnit.id.
  const heightmapData = new Map<string, number>();
  let heightmapLastWidth = 0;

  const heightmap: HeightmapStore = {
    get(unitId) {
      return heightmapData.get(unitId);
    },
    setAll(entries) {
      for (const [id, h] of entries) {
        heightmapData.set(id, h);
      }
    },
    get lastWidth() {
      return heightmapLastWidth;
    },
    set lastWidth(w: number) {
      heightmapLastWidth = w;
    },
  };

  return {
    transcript,
    parseCaches,
    uri: opts?.uri,
    viewState,
    session,
    expandedUserId: {
      get: getExpandedUserId,
      set: setExpandedUserId,
    },
    scroll: {
      get: () => scrollMode,
      set: (mode) => {
        scrollMode = mode;
      },
    },
    heightmap,
    dispose() {
      parseCaches.clearAll();
      disposeRoot();
    },
  };
}

export type BackgroundTasks = {
  readonly commands: readonly BackgroundCommandEntry[];
  readonly subagents: readonly SubagentRosterEntry[];
};

const NO_BACKGROUND_TASKS: BackgroundTasks = { commands: [], subagents: [] };

/** 画出来会不会不一样:条目、名字、子智能体的起点与走到第几步、能不能停。 */
function sameBackgroundTasks(a: BackgroundTasks, b: BackgroundTasks): boolean {
  const same = <T,>(x: readonly T[], y: readonly T[], key: (item: T) => string) =>
    x.length === y.length && x.every((item, i) => key(item) === key(y[i]));
  return (
    same(a.commands, b.commands, (c) => `${c.id}|${c.taskId}|${c.name}`) &&
    // 每一步的 id 与状态也要比:新一步开始时完成数不变,只比完成数的话「进行中」那一行永远进不了悬停时间线。
    same(a.subagents, b.subagents, (g) =>
      `${g.id}|${g.name}|${g.model ?? ''}|${g.startedAt ?? ''}|${g.completedSteps}|${g.canCancel ? 1 : 0}|${g.output?.length ?? 0}|${g.reasoning?.length ?? 0}|${g.calls.map((c) => `${c.toolCallId}:${c.status}:${c.title}:${c.category}:${c.detail}`).join(',')}`)
  );
}

type TurnRetry = { turnId: string; since: number };

function createSessionState(transcript: TranscriptApi): ChatSessionState {
  const [deliveries, writeDelivery] = createStore<Record<string, DeliveryMessagePresentation | undefined>>(Object.create(null));
  const [bodySizes, setBodySizes] = createSignal<ReadonlyMap<string, BodySize>>(new Map());
  const [fileReadings, setFileReadings] = createSignal<ReadonlyMap<string, FileReading>>(new Map());
  const [quotedMessages, setQuotedMessages] = createSignal<ReadonlyMap<string, QuotedMessage>>(new Map());
  const [permissions, setPermissions] = createSignal<readonly AcpPermissionRequest[]>([]);
  const [plan, setPlan] = createSignal<SessionPlans | null>(null);
  const [pendingPrompt, setPendingPrompt] = createSignal<PendingPrompt | null>(null);
  const [nativePublicationFailures, setNativePublicationFailures] = createSignal<ReadonlySet<string>>(new Set(), {
    equals: (before, next) => before.size === next.size && [...before].every(id => next.has(id)),
  });
  const [pendingMessages, setPendingMessages] = createSignal<readonly PendingPrompt[]>([]);
  const [retrying, setRetrying] = createSignal<TurnRetry | null>(null);
  const [generating, setGenerating] = createSignal(false);
  const [turnStarting, setTurnStarting] = createSignal<PendingPrompt['starting'] | null>(null);
  const [condition, setCondition] = createSignal<SessionCondition | null>(null);
  // 宿主每来一条消息都会重算一遍花名册;内容没变就别惊动转录(那会重排最后一档)。
  const [backgroundTasks, setBackgroundTasks] = createSignal<BackgroundTasks>(NO_BACKGROUND_TASKS, {
    equals: sameBackgroundTasks,
  });
  const [terminals, setTerminals] = createSignal<ReadonlyMap<string, TerminalState>>(new Map());
  const recordedTerminals = createMemo(() => new Map(
    transcript.state.committedTurns.flatMap(turn => turn.terminals ?? []).map(terminal => [terminal.terminalId, terminal])
  ));
  const pendingToolCallIds = createMemo(() => {
    const ids = new Set<string>();
    for (const request of permissions()) {
      if (request.toolCall) ids.add(request.toolCall.toolCallId);
    }
    return ids;
  });

  const state: ChatSessionSnapshot = {
    get permissions() {
      return permissions();
    },
    get plan() {
      return plan();
    },
    get pendingToolCallIds() {
      return pendingToolCallIds();
    },
    get pendingPrompt() {
      return pendingPrompt();
    },
    get pendingMessages() { return pendingMessages(); },
    get retrying() { return retrying(); },
    get generating() {
      return generating();
    },
    get turnStarting() { return turnStarting(); },
    get condition() {
      return condition();
    },
    get nativePublicationFailures() { return nativePublicationFailures(); },
    deliveredMessage: id => deliveries[id],
    bodySize: (messageId) => bodySizes().get(messageId),
    get fileReadings() { return fileReadings(); },
    quotedMessage: messageId => quotedMessages().get(messageId),
    get backgroundTasks() {
      return backgroundTasks();
    },
    terminalSnapshot(terminalId) {
      return terminals().get(terminalId) ?? recordedTerminals().get(terminalId) ?? null;
    },
  };

  return {
    state,
    setPermissions: (next) => setPermissions([...next]),
    setPlan,
    setPendingPrompt,
    setPendingMessages,
    setNativePublicationFailures: ids => setNativePublicationFailures(new Set(ids)),
    setRetrying,
    setGenerating,
    setTurnStarting,
    setCondition,
    setBackgroundTasks,
    publishDeliveredMessages(updates) {
      batch(() => { for (const [id, presentation] of updates) writeDelivery(id, presentation); });
    },
    setBodySize: (messageId, size) => {
      const known = bodySizes().get(messageId);
      if (known && known.width === size.width && known.height === size.height) return;
      setBodySizes(new Map(bodySizes()).set(messageId, size));
    },
    setFileReading: (href, reading) => {
      const known = fileReadings().get(href);
      if (known && known.name === reading.name && known.reason === reading.reason) return;
      setFileReadings(new Map(fileReadings()).set(href, reading));
    },
    setQuotedMessage: (messageId, message) => {
      const known = quotedMessages().get(messageId);
      if (known !== undefined && (known === message || (known && message && known.from === message.from && known.fromId === message.fromId
        && known.content === message.content && known.gone === message.gone))) return;
      setQuotedMessages(new Map(quotedMessages()).set(messageId, message));
    },
    setTerminals: (next) => setTerminals(new Map(next.map(terminal => [terminal.terminalId, terminal]))),
  };
}

function syncConnectedTurn(
  state: ChatState,
  previousTurnId: string | null,
  turn: TranscriptTurn | null,
  options: ConnectSessionOptions,
): void {
  const pending = state.session.state.pendingPrompt;
  if (turn && pending && (!pending.delivery || inputShown(pending.id, [turn]))) state.session.setPendingPrompt(null);
  if (previousTurnId !== null && previousTurnId !== (turn?.id ?? null)) {
    // ❌ 别在这里就把刚讲完的那一轮抹掉。调用方收到这个回调后要去后端对账（实测一次往返 ~100ms），
    // 而已提交列表只由对账结果 seed 填充 —— 先抹掉就等于让画面整段空掉一百毫秒：transcript 消失、
    // 输入框退回空会话的占位文案再弹回来。用户看到的是「答完了反而闪一下」。
    // 保留最后这一帧，由对账落地时的 seed 覆盖它（失败也会清，见 acp-chat-store._refreshHistory）。
    options.onTurnCommitted();
    // 连续排队时,显示节拍可能直接从 A 发到 B,中间没有空帧。同样要对账 A,但立即画 B;
    // 先通知再换帧,让宿主保留 A 的身份,历史请求回来时才不会把仍在流式的 B 清掉。
    if (turn) state.transcript.activeTurn.set(turn);
  } else {
    state.transcript.activeTurn.set(turn);
  }
}

export function connectSession(
  state: ChatState,
  source: ConnectSessionSource,
  options: ConnectSessionOptions
): () => void {
  const liveTurn = source.activeTurn;
  let activeTurnId = liveTurn?.getSnapshot()?.id ?? null;

  const syncSessionState = (): void => {
    const snapshot = source.sessionState.getSnapshot();
    state.session.setPermissions(snapshot?.pendingPermissions ?? []);
    state.session.setGenerating(snapshot?.isGenerating ?? false);
    state.session.setRetrying(snapshot?.activeTurnId && snapshot.retrying
      ? { turnId: snapshot.activeTurnId, since: snapshot.retrying.since } : null);
  };

  const syncPlan = (): void => {
    state.session.setPlan(source.plan.getSnapshot() ?? null);
  };

  // One transcript update (#2296): clearing the landed pending prompt and setting the turn that carries it
  // are a single Solid batch. Two writes let every row observe the turn without its input in between, so
  // the input's row is unmounted and mounted again with new DOM nodes.
  const syncActiveTurn = (): void => batch(() => {
    if (!liveTurn) return;
    const turn = liveTurn.getSnapshot() ?? null;
    syncConnectedTurn(state, activeTurnId, turn, options);
    activeTurnId = turn?.id ?? null;
  });
  const syncTerminals = (): void => {
    if (!source.terminals) return;
    state.session.setTerminals(source.terminals.getSnapshot() ?? []);
  };

  syncSessionState();
  syncPlan();
  syncActiveTurn();
  syncTerminals();

  const unsubs = [
    source.sessionState.subscribe(syncSessionState),
    source.plan.subscribe(syncPlan),
    ...(liveTurn ? [liveTurn.subscribe(syncActiveTurn)] : []),
    ...(source.terminals ? [source.terminals.subscribe(syncTerminals)] : []),
  ];
  return () => {
    for (const unsub of unsubs) unsub();
  };
}
