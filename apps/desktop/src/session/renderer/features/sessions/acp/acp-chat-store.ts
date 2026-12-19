import { projectSenderSessionInputs } from '@/lib/pendingSessionInput';
import { readWorkspace, writeWorkspace } from '@/lib/workspace/workspace';
import { messageFailureNotice, type MessageFailureAttempt } from '@/lib/messageFailureNotice';
import { runNativeInputAction } from '@/lib/nativeInputFailureNotice';
import type { Settlement } from '@gugu/session-core/session-record/contract';
import type {
  ChatContext,
  ChatState,
  ChatView,
  PendingPrompt,
  TranscriptTurn,
} from '@gugu/session-chat-ui';
import { connectSession, createChatState, inputTakenOver, pinTopMode, runningBackgroundTaskIds, type ScrollMode } from '@gugu/session-chat-ui/headless';
import { inputSendLook } from '@session-chat/state/pending-prompt';
import {
  permissionTitle,
  permissionDescription,
  type HistoryCursor,
  type GuguPermissionMode,
  isDestructivePermissionMode,
  type PromptAttachment,
  type PromptDraft,
  type PromptInput,
  type QueuedPrompt,
  type QueuedPromptEdit,
  terminalPresentation,
  type TerminalState,
} from '@gugu/session-core/acp/client';
import type {
  CommandItem,
  ComposerEffortOption,
  ComposerModelOption,
  ComposerPermissionModeOption,
  ComposerQueuedPrompt,
} from '@gugu/session-ui/react/components';
import type { TurnAnnotation } from '@gugu/session-core/acp/client';
import { advertisedCommandItems } from './slash-command-matching';
import { permissionWaitKind, type AcpPermissionRequest } from '@gugu/session-core/acp/models/permissions';
import type { AcpStartStage, AgentState, HistoryPage, PermissionWaitKind, SessionState } from '@gugu/session-core/acp';
import type { StageName } from '@gugu/core/local/session-life/types';
import { isDeepEqual } from '@gugu/session-shared';
import { action, computed, makeObservable, observable, reaction, runInAction, when } from 'mobx';
import { discardSessionLifeRow, endSessionLife, forkSessionLife, readSessionLife, retryUnknownSessionInput, sessionLifeView, startSessionLife, stopSessionLife } from '../stores/session-life-views';
import { creationMessageId, lifeHoldIsFailure, lifeIsStarting, startPhase, type LifeView } from '@shared/core/sessions/session-life';
import type { Session } from '@shared/core/sessions/sessions';
import { sendThroughCustody } from './queue-native-input';
import { changeRejectedSessionInput, queuedSessionInputs, retrySessionInput, subscribeSessionInputs } from '@/lib/outbox/kinds/sessionInput';
import type { SessionInput } from '@/lib/sessionInput';
import { projectSessionPendingInput } from '@/lib/pendingSessionInput';
import { hostRowPrompts, settledHostRow } from '@/lib/pendingSessionDeliveries';
import { hostEmitsInserts } from '@/lib/agents/hostEmitsInserts';
import { batch } from 'solid-js';
import { AcpLiveSession, asValueSource } from '@renderer/lib/acp/acp-live-session';
import { attachAcpSessionWhenReady } from '@renderer/lib/acp/acp-session-attachment';
import { getAcpRuntimeClient } from '@renderer/lib/acp/runtime-client';
import { watchRunningSession, type RunningSessionWatch } from '@renderer/lib/acp/running-sessions';
import { machineClient, machineLinkHandingOff, machineLinkState, onMachineReconnected } from '@renderer/lib/machine-clients';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { getAgentConfigRuntimeClient } from '@renderer/lib/agent-config/runtime-client';
import { getSharedChatContext } from '@renderer/lib/chat/shared-chat-context';
import { sideChatOwnTurns } from './history-composition';
import { TimelineFeed } from './timeline-feed';
import { projectOwnerNotifications } from '@gugu/session-core/session-record/owner-notifications';
import { splitActiveTurn } from '@gugu/session-core/session-record/runtime-turn';
import { toast } from '@renderer/lib/hooks/use-toast';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import type { SessionMessageKey } from '@renderer/localization/messages';
import { failureReason, failureText } from '../gugu-reason';
import { messageForUser, serverDenial } from '@/lib/account/userFacingError';
import type { ModelSettingRejection } from '../session-config/model-setting-rejection';
import { rpc, rpcOn } from '@renderer/lib/ipc';
import { log } from '@renderer/utils/logger';
import { sessionHasPriorContext } from '@renderer/lib/core/sessions/prior-context';
import { sessionRegistry } from '../stores/session-registry';
import { getSessionPageStore } from '../stores/session-selectors';
import type { SessionPageStore } from '../stores/session-store';
import { isUnregistered } from '../stores/session-page-guards';
import { type AcpLoadError, isConnectionLostError, resultError, toLoadError } from './acp-load-error';
import { bindSessionTerminalOutputs } from './acp-terminal-output-binding';
import { recordedContextUsage } from './recorded-context-usage';
import { notifyCommittedTurn } from '@renderer/lib/session-output-observers';
import { containsUserPrompt, describeFailureCause, failedTurnId, lifeFailureError, pendingPersistentFork, queuedPromptTurn } from './acp-chat-store-helpers';
import * as editRevert from './acp-chat-store-edit';
import * as historyWindow from './acp-chat-store-history';
import * as queue from './acp-chat-store-queue';
import * as settings from './acp-chat-store-settings';

/**
 * 起会话途中到那台机器的线断了,先等它这么久:换线(开机时咕咕云 → 隧道)、几秒的抖动都在这里面悄悄重开,
 * 界面 ❌ 出「连接断了」那一行;等满了还没回来才说(那一行之后线回来时照旧自己再开)。
 */
export const MACHINE_LINK_GRACE_MS = 8_000;

/** 宿主那边还没起完(或没起)的生命周期:停着的会话等它离开这几格再重挂。 */
const HOST_NOT_SETTLED: ReadonlySet<string> = new Set(['closed', 'lost', 'starting', 'replaying']);

/**
 * 一次实时设置改动**留给调用方**的那一件事。
 *
 * `null` = 没有后续动作(已经用 toast 说完了,或者要等下一轮确认)。
 * `applied` = 活会话**确认**生效了 —— 调用方据此让会话记录跟上(#6182:不报当前模型的 harness,
 *   触发器只能读记录;不跟上就是「账本已是新模型、界面仍是旧的」)。
 * `restart-required` = 这一维只能重开会话才换得成 ⇒ 调用方必须把那个**已有的**重启动作摆出来。
 * ⚠️ 它是一个**产品状态**,不是一句错误文案 —— 这正是 #5556 的病根:曾经它只是一句
 *    点不到任何东西的错误提示。
 */
type LiveSettingOutcome =
  | { kind: 'applied'; effectiveValue: string }
  | { kind: 'restart-required'; requestedValue: string; launchPermissions?: true }
  | ModelSettingRejection
  | null;

interface AgentAffordances {
  /** Occupied: a turn runs, or an input is still on its way. A new input queues behind it. */
  isWorking: boolean;
  isBusy: boolean;
  hasPendingPermission: boolean;
  canSubmit: boolean;
  /** A turn runs that a stop reaches: what the stop button, "cancel and send now" and a reload's interruption read. */
  canCancel: boolean;
}

// A parked agent's background work contributes to isBusy, while the composer permits sending.
function agentIsWorking(state: SessionState | undefined): boolean {
  return state ? state.lifecycle === 'working' || state.lifecycle === 'cancelling' : false;
}

/** A session this page created, still being created or prepared by the host (@@@creation-before-the-host). */
function preparingBornHere(page: SessionPageStore): boolean {
  return page.bornHere && ((isUnregistered(page) && page.phase === 'creating') || (page.state === 'unprovisioned' && page.phase === 'provision'));
}

type StoredPromptAttachment = Extract<PromptAttachment, { type: 'attachment' }>;

export type AcpPromptAttachment = {
  ref: StoredPromptAttachment;
  previewUrl?: string;
};

/** 弹窗标题:没做成的那件事(`acpFailure.*`,双语)。 */
type BootstrapOptions = { attachOnly?: boolean; retry?: boolean };
type HistoryRefreshOptions = { preserveLiveTurn?: boolean };
type AcpFailureTitle = Extract<SessionMessageKey, `acpFailure.${string}`>;

type PermissionQueueItem = {
  requestId: string;
  toolCallId: string | null;
  title: string;
  description?: string;
  options: Array<{ optionId: string; name: string; kind: string }>;
  waitKind: PermissionWaitKind;
  /** What the approval card shows: the call that asks, and the structured subject (a command) when there is one. */
  toolCall?: AcpPermissionRequest['toolCall'];
  subject?: AcpPermissionRequest['subject'];
};

export { isVisibleQueuedPrompt } from '@shared/core/sessions/visible-queued-prompt';

export type { AcpLoadError } from './acp-load-error';

export class AcpChatStore {
  readonly chatContext: ChatContext;
  readonly chatState: ChatState;

  session: AcpLiveSession | null = null;
  historyLoading = true;
  /**
   * The asks this session's timeline keeps (its settlements), as the page's own feed reads them; null when the page has
   * no feed (a runtime view). The bands above the composer read these instead of following the timeline a second time.
   */
  hostSettlements: Readonly<Record<string, Settlement>> | null = null;
  /** The host let go turns before the oldest held, its store having failed (`TimelineSnapshot.olderLost`). */
  historyLost = false;
  /**
   * 一轮讲完后的对账撞上断线:那一轮原样留在屏上,等线回来再对一次账(`_refreshHistory`)。true 时消息列表末尾说
   * 「连接断了,连上后补全这一轮」。
   */
  reconcileAwaitingLink = false;
  /** A failure of opening / attaching this page; a failed session-life view says its own (`loadError`). */
  private _loadError: AcpLoadError | null = null;
  private _draftSubmissionId = crypto.randomUUID();
  get draftSubmissionId(): string { return this._draftSubmissionId; }
  renewDraftSubmission(): void { this._draftSubmissionId = crypto.randomUUID(); }
  /** Life views up to this version answered an earlier attempt: a retry does not show them again. */
  private _lifeRetriedVersion = 0;
  private _unwatchLife: (() => void) | null = null;
  private _unwatchLifeHead: (() => void) | null = null;
  private _unwatchTurnStarting: (() => void) | null = null;
  private _unwatchSenderInputs: (() => void) | null = null;
  /** Opened on a stopped session: nothing to attach to until it runs again. */
  private _attachWhenReady = false;
  private _creationDispatch: string | null = null;
  private _attachmentAbort: AbortController | null = null;
  /**
   * The custody row the transcript draws as the next turn (`pendingPrompt`), while it waits for that turn: from the
   * send on it sits where its turn will be, ❌ first in the tray above the composer and then up in the transcript.
   */
  transcriptPendingId: string | null = null;
  /**
   * Failed-start inputs remain in host custody and are projected into the transcript, never stored as history.
   * Compared by value (`observable.struct`): it is re-derived on every projection of the session, which a running turn
   * makes with each streamed chunk, and an unchanged list must not re-render the panel and composer that read it.
   */
  failedRowIds: string[] = [];
  /**
   * #6552 在飞的开场(`_runBootstrap`)数。>0 且还没挂上会话 = 引擎会话在起:这段里模型 / 强度照样能选 ——
   * 选择交给运行时,由启动在 `session/new` 之后设模型/强度那一步采用。计数而不是布尔:重挂 / 重试会在
   * 上一次开场落定前再开一次(见 `reattachAfterHostReload`),先落定的那次不能把「在起」清掉。
   */
  private _bootstrapsInFlight = 0;
  /** #6552 这段里用户选的模型 / 强度(已交给运行时)。会话挂上之后以活会话报的为准,这份清空。 */
  startupChoice: { model?: string; effort?: string } = {};
  messageCount = 0;
  /**
   * 转录每同步一次就 +1。子智能体跑的那些调用折进**已收口**那一轮的派发卡下面(`reduceSubagentStream`),
   * 顶层条数不变 ⇒ `messageCount` 不动;后台列表的步数与悬停时间线跟它走就一直停在打开会话那一刻。
   */
  transcriptRevision = 0;
  isSettledSeed?: (text: string) => boolean;
  get hasPendingDraft(): boolean { return this._pendingDraftRev !== null; }
  // The host can acknowledge a local edit before the device/account needed for its durable slot arrives.
  draftAwaitingSlot = false;
  draftText = '';
  queuedEditDraft: { id: string; text: string } | null = null;
  queueEditPending = false;
  /** @internal Also read by acp-chat-store-queue.ts, as are `_queueEditTimer` and `_storedQueue`. */
  _senderInputs: readonly SessionInput[] = [];
  _queueEditTimer: ReturnType<typeof setTimeout> | null = null;
  reverting = false;
  messageEdit: { itemId: string; text: string; restoreFiles?: boolean } | null = null;
  /**
   * 运行时最近一次报的「本进程里还在跑」的后台任务 id(#6582);`null` = 对面没报这一格(旧运行时)。
   * 只由挂着的活会话的 sessionState 写 —— 读它走 `runningBackgroundTaskIds`。
   */
  private _runtimeBackgroundTaskIds: readonly string[] | null = [];
  /**
   * 运行时登记册里还在跑的子智能体(`toolCallId` 与派它那次调用的 `agentToolUseId` 都算)。
   * 库里读出来的旧轮可能是上一个进程派的,随进程没了、永远等不来完成通知 —— 后台列表只留这里有的(与后台命令同一条,#6582)。
   */
  private _runtimeLiveSubagentIds: readonly string[] = [];
  /** Subagents as the runtime's registry has them, each with the calls it has made so far (#2500). */
  private _runtimeLiveSubagents: readonly AgentState[] = [];

  private _view: ChatView | null = null;
  private _bootstrapped = false;
  /** Waiting for the host to prepare a session this page created (@@@creation-before-the-host); its stop. */
  private _awaitingRegistration: (() => void) | null = null;
  /** 转录已放掉(`releaseTranscript`),下一次上屏时重读。 @internal Also read by acp-chat-store-history.ts. */
  _transcriptReleased = false;
  /**
   * #6497 宿主把这条会话停掉了(见 `_onSessionClosedByHost`),或者 #980 打开时它就没在跑(见 `_park`):
   * 停着,下一次发消息要把它起起来。只在「停着、还没挂上」这一段为真;任何一次重新开场(`_runBootstrap`)都把它清掉。
   */
  private _closedByHost = false;
  /**
   * #980 一次「打开」在路上(`_open`):画库里那份 + 问一句它在不在跑。这段**不算在起**(`starting`):
   * 换模型 / 权限档照停着的会话记下,发一句照停着的会话起。
   */
  private _opening = 0;
  /** #980 停着时盯着运行时会话表的那一格:宿主把它拉起来(投递、定时、别的设备上发的那句)就挂上去。 */
  private _parkWatch: RunningSessionWatch | null = null;
  private _parkReplacement: Promise<RunningSessionWatch> | 'retry' | null = null;
  /** 上一次失败出在「打开」那一步(读不到它在不在跑):再试一次 / 线回来时再打开一次,❌ 借机把它起起来。 */
  private _reopenOnRetry = false;
  /** @internal Also read by acp-chat-store-history.ts. */
  _disposed = false;
  /** Read-only queue snapshot while the provider is stopped. */
  _storedQueue: Array<Pick<PromptInput, 'text' | 'origin'>> = [];
  private _storedQueueGeneration = 0;
  /**
   * 到这条会话所在那台机器的线「从断变通」了几次(本机会话不数)。线断掉的那种失败(`connection_lost`)
   * 只在它往上跳的那一下自动再开一次 —— 每次变通至多一次,❌ 循环重试。
   */
  private _linkOpenings = 0;
  private _unwatchMachineLink: (() => void) | null = null;
  /** 在宽限里等线回来的那几次开场(`_awaitMachineLink`):线变通、会话页关掉时各叫一遍。 */
  private readonly _linkWaiters = new Set<() => void>();
  private _visualEvidenceOverride = false;
  private _unsubs: Array<() => void> = [];
  private _draftRev = 0;
  private _pendingDraftRev: number | null = null;
  pendingPermissionMode: {
    modeId: string;
    turnId: string;
    requestId: number;
  } | null = null;
  /** @internal Also read by acp-chat-store-settings.ts, as is `_modelSettingRecovery`. */
  _permissionModeRequestId = 0;
  /** A model failure stays beside that setting until a model change is confirmed. */
  modelSettingError: string | null = null;
  _modelSettingRecovery = false;
  private _draftTimer: number | null = null;
  private _lastQueuedPrompts: QueuedPrompt[] = [];
  /** The side chat's fork entry in session-life (`lifeFork`); ended when the page is disposed. */
  private _forkOpened: Promise<void> | null = null;
  private _lastActiveTurnId: string | null = null;
  /**
   * The history on screen: the session's timeline (`TimelineFeed`), opened with the page and followed until the
   * transcript is released. It goes on while the runtime starts, stops or is attached again, so attaching reads none.
   * A side chat is a runtime-only fork with no record: its history is what its runtime holds (the fields below).
   * @internal Also read by acp-chat-store-history.ts.
   */
  readonly _history: TimelineFeed | null;
  /** The timeline's first read (and the pages to the reader's row) has landed: until then nothing of it is drawn. */
  private _historyDrawn = false;
  /** The running turn as the timeline last drew it (`_seedFromTimeline`); read through `runningTurn`. */
  private _timelineRunningTurn: TranscriptTurn | null = null;
  /** The timeline's terminals as last drawn: a push that kept them draws nothing new. */
  private _drawnTerminals: readonly TerminalState[] | null = null;
  // @internal The side chat's runtime window below is also read and written by acp-chat-store-history.ts.
  /** A side chat's turns as its runtime has them: the page read when it attached, then each change (@@@history-change-cursor). */
  _runtimeTurns: TranscriptTurn[] = [];
  _runtimeCursor: HistoryCursor | null = null;
  _runtimeCount = 0;
  /** The seq of the first turn of that page: changes are read from it, older pages end before it. */
  _runtimeWindowStartSeq = 0;
  /**
   * 每次开场 +1。在途的翻页 / 重读回来时对不上号就丢弃结果 —— 否则重挂之前发出去的请求
   * 会把上一轮的状态写回来(评审 #4)。
   * @internal Also bumped by `revertMessage` in acp-chat-store-edit.ts, read by acp-chat-store-history.ts.
   */
  _historyGeneration = 0;
  /** A side chat's older runtime pages, oldest first, and the cursor of the next one (`null` = the top). */
  _olderHistoryTurns: TranscriptTurn[] = [];
  _olderCursor: number | null | undefined = undefined;
  /** 一次只翻一页 —— `onReachStart` 在到顶期间会反复触发。 */
  _loadingOlder = false;

  constructor(
    readonly sessionId: string,
    readonly projectId: string,
    readonly runtimeView?: {
      id: string;
      forkFromProviderSessionId: string;
      forkedFromSessionId?: string;
    }
  ) {
    const runtimeSessionId = runtimeView?.id ?? sessionId;
    // 侧边聊天(运行时分叉)跑在来源会话所在的那台机器上:把它的运行时 id 记到那台机器名下,
    // ❌ 落到本机(本机没有那条会话、也没有那个工作目录)(#6264 一套工作台)。
    const sourceMachine = runtimeView ? machineRegistry.machineOf(sessionId) : null;
    if (runtimeView && sourceMachine) machineRegistry.register(sourceMachine, [runtimeView.id]);
    this.chatContext = getSharedChatContext();
    this.chatState = createChatState(this.chatContext, { uri: runtimeSessionId });
    if (!runtimeView) this._keepReadingPosition(sessionId);
    const historyChanged = () => {
      this._seedFromTimeline();
      const settlements = this._history!.state.settlements;
      if (settlements !== this.hostSettlements) runInAction(() => { this.hostSettlements = settlements; });
      const lost = this._history!.olderLost;
      if (lost !== this.historyLost) runInAction(() => { this.historyLost = lost; });
    };
    const historyFailed = (error: unknown) => this._toastError('acpFailure.refreshHistory', error);
    this._history = runtimeView ? null : new TimelineFeed(sessionId, machineRegistry.machineOf(sessionId) ?? null, historyChanged, historyFailed);
    if (this._history) this.hostSettlements = this._history.state.settlements;

    makeObservable<this, '_creationDispatch' | '_timelineRunningTurn' | '_nextTurnStart' | '_bootstrapped' | '_bootstrapsInFlight' | '_runtimeBackgroundTaskIds' | '_runtimeLiveSubagentIds' | '_runtimeLiveSubagents' | '_storedQueue' | '_loadError' | '_lifeRetriedVersion' | '_senderInputs'>(this, {
      _creationDispatch: observable,
      _senderInputs: observable.ref,
      _timelineRunningTurn: observable.ref,
      _bootstrapped: observable,
      _storedQueue: observable.ref,
      _runtimeBackgroundTaskIds: observable.ref,
      runningBackgroundTaskIds: computed,
      _runtimeLiveSubagentIds: observable.ref,
      _runtimeLiveSubagents: observable.ref,
      liveSubagentIds: computed,
      liveSubagents: computed,
      session: observable.ref,
      pendingPermissionMode: observable.ref,
      modelSettingError: observable,
      historyLoading: observable,
      hostSettlements: observable.ref,
      historyLost: observable,
      reconcileAwaitingLink: observable,
      _loadError: observable.ref,
      _lifeRetriedVersion: observable,
      transcriptPendingId: observable,
      failedRowIds: observable.struct,
      loadError: computed,
      _bootstrapsInFlight: observable,
      starting: computed,
      _nextTurnStart: computed,
      startupChoice: observable.ref,
      messageCount: observable,
      transcriptRevision: observable,
      draftText: observable,
      queuedEditDraft: observable.ref,
      queueEditPending: observable,
      queuedPromptEdit: computed,
      beginQueuedPromptEdit: action,
      changeQueuedPromptEdit: action,
      finishQueuedPromptEdit: action,
      reverting: observable,
      messageEdit: observable.ref,
      beginMessageEdit: action,
      changeMessageEdit: action,
      cancelMessageEdit: action,
      canRevertHistory: computed,
      model: computed,
      modelOptions: computed,
      fastModelIds: computed,
      permissionMode: computed,
      permissionModeOptions: computed,
      detachedPermissionTier: computed,
      stoppedWithRecord: computed,
      effort: computed,
      effortOptions: computed,
      fastModeGroup: computed,
      commands: computed,
      permissionQueue: computed,
      queuedPrompts: computed,
      // A new object on every transcript sync (`transcriptRevision`): compared by value, or the composer redraws with every
      // streamed chunk of the agent's reply.
      affordances: computed.struct,
      committedTurns: computed,
      bootstrap: action,
      releaseTranscript: action,
      isEmpty: computed,
      showHistoryLoading: computed,
      submitPrompt: action,
      stop: action,
      setModel: action,
      setMode: action,
      setEffort: action,
      setFastMode: action,
      resolvePermission: action,
      editQueuedPrompt: action,
      deleteQueuedPrompt: action,
      reorderQueuedPrompts: action,
      sendQueuedPromptNow: action,
      setDraftText: action,
      exportTranscript: action,
      retry: action,
      installVisualEvidenceFixture: action,
    });
  }

  get runtimeSessionId(): string {
    return this.runtimeView?.id ?? this.sessionId;
  }

  get starting(): boolean {
    return this._bootstrapsInFlight > 0 && this.session === null;
  }

  get isTransient(): boolean {
    return this.runtimeView !== undefined;
  }

  get model(): string | null {
    if (this.session) return this.session.config.current().modelOptions?.selected ?? null;
    // #6552 还在起 / #7342 停下了:下一次起就用的那个 —— 用户起动这段里选的,否则会话记录里的(宿主照它起)。
    // ❌ 停下时答 null:触发器会退回占位的「模型」,把一个记着的事实画成了不知道。
    return this.startupChoice.model ?? this._sessionRecord()?.model ?? null;
  }

  /**
   * 这条会话的 agent 收不收图片(ACP `initialize` 的 `promptCapabilities.image`)。
   * `null` = 会话还没起来,能力**未知** —— 与「声明了不收」是两件事,分路时按未知处理
   * (见 `imageAttachmentRoute`)。
   */
  get acceptsImagePrompts(): boolean | null {
    const session = this.session;
    return session ? session.config.current().acceptsImagePrompts : null;
  }

  get modelOptions(): Record<string, ComposerModelOption> | null {
    const options = this.session?.config.current().modelOptions;
    if (!options) return null;
    return Object.fromEntries(
      options.available.map((option) => [
        option.id,
        { name: option.name, description: option.description },
      ])
    );
  }

  get fastModelIds(): ReadonlySet<string> {
    return new Set(this.session?.config.current().modelOptions?.available
      .filter(option => option.features?.fastSupported).map(option => option.id));
  }

  get permissionMode(): string | null {
    const session = this.session;
    if (!session) return null;
    const activeTurnId = session.sessionState.current().activeTurnId;
    const pending = this.pendingPermissionMode;
    if (pending && pending.turnId === activeTurnId) return pending.modeId;
    return session.config.current().modeOptions?.selected ?? null;
  }

  /**
   * #7342 停下了(没有活会话、也不在起)时,记录里那一档 —— 下一次起就按它设(宿主照记录起)。
   * 活会话、还在起、侧边聊天(借来源会话的记录)都答 null:前两者有自己的读数或已经发出去的启动参数,
   * 后者那份记录不是它的。
   */
  /** Stopped, with a record of its own: a setting chosen now goes into the record, and the next start arms it. */
  get stoppedWithRecord(): boolean {
    return !this.session && !this.starting && !this.isTransient && !!this._sessionRecord();
  }

  get detachedPermissionTier(): GuguPermissionMode | null {
    if (this.session || this.starting || this.isTransient) return null;
    return this._sessionRecord()?.permissionMode ?? null;
  }

  /**
   * 会话记录里那一档,不论会话在不在跑 —— 给权限一维走 `reload-session` 的家(dsh)摆下拉用:它的活会话也不报档位表,
   * 档位在 spawn 那刻按记录进进程,所以记录就是这条会话此刻的那一档。侧边聊天借来源会话的记录,答 null。
   */
  get recordedPermissionTier(): GuguPermissionMode | null {
    if (this.isTransient) return null;
    // Only the recorded tier is shown. A record without one (a host from before migration 0052) shows none: the
    // start path reads it through resolveSessionPermissionMode and fails loudly; the view ❌ guesses a tier.
    return this._sessionRecord()?.permissionMode ?? null;
  }

  get permissionModeOptions(): Record<string, ComposerPermissionModeOption> | null {
    const options = this.session?.config.current().modeOptions;
    if (!options) return null;
    return Object.fromEntries(
      options.available.map((option) => [
        option.id,
        {
          name: option.name,
          description: option.description,
          disabled: option.disabled,
          reviewByHaiku: option.reviewByHaiku,
          reviewer: option.reviewer,
          destructive: isDestructivePermissionMode(option.id),
        },
      ])
    );
  }

  get effort(): string | null {
    if (this.session) return this.session.config.current().efforts?.selected ?? null;
    // 同 `model`:还在起、停下了都答下一次起用的那一档。
    return this.startupChoice.effort ?? this._sessionRecord()?.effort ?? null;
  }

  get effortOptions(): Record<string, ComposerEffortOption> | null {
    const options = this.session?.config.current().efforts;
    if (!options) return null;
    return Object.fromEntries(
      options.available.map((option) => [
        option.id,
        { name: option.name, description: option.description },
      ])
    );
  }

  get fastModeGroup() {
    return this.session?.config.current().fastMode ?? null;
  }

  get commands(): CommandItem[] {
    return advertisedCommandItems(this.session?.config.current().availableCommands ?? []);
  }

  get permissionQueue(): PermissionQueueItem[] {
    return (this.session?.sessionState.current().pendingPermissions ?? []).map((request) => ({
      requestId: request.requestId,
      toolCallId: request.toolCall?.toolCallId ?? null,
      title: permissionTitle(request),
      description: permissionDescription(request),
      options: request.options.map((option) => ({
        optionId: option.optionId,
        name: option.name,
        kind: option.kind,
      })),
      waitKind: permissionWaitKind(request),
      toolCall: request.toolCall,
      subject: request.subject,
    }));
  }

  /**
   * 进行中的那一轮里有没有这次工具调用 —— 计划卡画在它身上(#7139),没到之前输入框上那条还得留着。
   * 读会话自己的 activeTurn(mobx),❌ 流的 transcript(Solid):工具行一到，输入框(observer)当场重算。
   */
  hasActiveToolCall(toolCallId: string): boolean {
    const items = this.runningTurn?.items ?? [];
    return items.some((item) => 'toolCallId' in item && item.toolCallId === toolCallId);
  }

  /**
   * The turn running now. It is the timeline's, the one its runtime names (`splitActiveTurn`): the page draws the session
   * from its timeline alone. A side chat has no timeline (a runtime-only fork) and reads its runtime's.
   */
  get runningTurn(): TranscriptTurn | null {
    return this._history ? this._timelineRunningTurn : this.session?.activeTurn.current() ?? null;
  }

  get queuedPrompts(): ComposerQueuedPrompt[] { return queue.queuedPrompts(this); }

  get queuedPromptEdit(): { id: string; text: string; originalDraftText: string; pending: boolean } | null { return queue.queuedPromptEdit(this); }

  /**
   * behavior session-page「键盘导航」: what ↑ in the composer walks back through.
   *
   * Derived from the committed transcript rather than kept as a side list, so it survives a reload
   * and cannot drift from the messages the session actually shows. Deliberately a method, not a
   * mobx getter: the transcript is solid-js state, and a mobx computed over it would cache against
   * dependencies that never invalidate. It is read once per keypress, so recomputing is fine.
   */
  promptHistory(): string[] {
    const prompts: string[] = [];
    const transcript = this.chatState.transcript.state;
    // The in-flight turn counts, and so does the optimistic prompt that has not become a turn yet:
    // right after sending, "上一条输入" is the one just sent — reading only committed turns would
    // hand back the one before it, which is the single most likely moment for ↑ to be pressed.
    const turns = [
      ...transcript.committedTurns,
      ...(transcript.activeTurnSnapshot ? [transcript.activeTurnSnapshot] : []),
    ];
    for (const turn of turns) {
      for (const item of turn.items) {
        if (item.kind !== 'message' || item.role !== 'user') continue;
        if (item.text.trim()) prompts.push(item.text);
      }
    }
    const pending = this.chatState.session.state.pendingPrompt?.text?.trim();
    // The optimistic prompt becomes a real user message the moment the turn opens, so only add it
    // while the tail does not already say the same thing.
    if (pending && prompts[prompts.length - 1] !== pending) prompts.push(pending);
    return prompts;
  }

  /** `currentWindow`:此刻模型的上下文窗口(选项里的 `contextWindowSize`),给换了模型之后的记录读数当分母。 */
  usageIn(currentWindow?: number): {
    contextUsed: number;
    contextSize: number;
    autoCompact?: { defaultTokens: number; ceiling: number };
    cost?: { amount: number; currency: string } | null;
  } | null {
    const session = this.session;
    const live = session?.usage.current() ?? null;
    // 分叉的侧边聊天借的是来源会话的 id:记录里那份是来源的读数,❌ 拿来当它自己的。
    if (live || this.isTransient) return live;
    // #7342 活会话没有读数(停下了 / 还在起 / 重开后还没跑完一轮):画记录里那份最后读数,归属判据见 recordedContextUsage。
    // 停下时 ❌ 拿记录里的模型去比:那是另一套 id(平台模型不在那一格)。
    const currentModelId = session
      ? (session.config.current().modelOptions?.selected ?? null)
      : (this.startupChoice.model ?? null);
    return recordedContextUsage(this._sessionRecord(), currentModelId, currentWindow);
  }

  /**
   * 面板后台命令花名册的筛子(#6582):运行时说本进程里还在跑的任务 id。没挂着会话 = `[]`
   * (没有活着的进程就没有在跑的命令);`null` = 旧运行时没报这一格,花名册不筛。
   */
  get runningBackgroundTaskIds(): readonly string[] | null {
    return this.session ? this._runtimeBackgroundTaskIds : [];
  }

  /**
   * The finished turns, for a mobx reader: a new array only when one of them changed (`_seedFromTimeline` seeds only then),
   * so a streamed reply, which syncs the transcript per chunk, does not reach it. The array is solid-js state: read through
   * `transcriptRevision`, the dependency its writers bump.
   */
  get committedTurns(): readonly TranscriptTurn[] {
    void this.transcriptRevision;
    return this.chatState.transcript.state.committedTurns;
  }

  /** 没挂着活会话 = 一个都不在跑。 */
  get liveSubagentIds(): readonly string[] {
    return this.session ? this._runtimeLiveSubagentIds : [];
  }

  /** The panel draws a running subagent's calls from here; they are not in the transcript (#2500). */
  get liveSubagents(): readonly AgentState[] {
    return this.session ? this._runtimeLiveSubagents : [];
  }

  private _syncLiveSubagentIds(agents: readonly AgentState[]): void {
    // Settled ones stay: a command a subagent started in the background can outlive it, and hangs on its step.
    const running = agents.filter((agent) => agent.status === 'running' || (agent.steps?.length ?? 0) > 0);
    const shown = this._runtimeLiveSubagents;
    if (running.length !== shown.length || running.some((agent, index) => agent !== shown[index])) this._runtimeLiveSubagents = running;
    const next = agents
      .filter((agent) => agent.status === 'running')
      .flatMap((agent) => (agent.agentToolUseId ? [agent.toolCallId, agent.agentToolUseId] : [agent.toolCallId]));
    const previous = this._runtimeLiveSubagentIds;
    if (next.length !== previous.length || next.some((id, index) => id !== previous[index])) this._runtimeLiveSubagentIds = next;
  }

  private _syncRuntimeBackgroundTaskIds(state: Parameters<typeof runningBackgroundTaskIds>[0]): void {
    const next = runningBackgroundTaskIds(state);
    const previous = this._runtimeBackgroundTaskIds;
    const same = next === previous || (next !== null && previous !== null
      && next.length === previous.length && next.every((id, index) => id === previous[index]));
    if (!same) this._runtimeBackgroundTaskIds = next;
  }

  // Edit / revert group: the bodies live in acp-chat-store-edit.ts; these delegates keep the annotations and `this`.
  get canRevertHistory(): boolean { return editRevert.canRevertHistory(this); }

  canRevertMessage(itemId: string): boolean { return editRevert.canRevertMessage(this, itemId); }

  isRejectedInput(itemId: string): boolean {
    return queuedSessionInputs(this.runtimeSessionId).some(input => input.id === itemId && input.admission === 'rejected');
  }

  /** A failed send, the sender's refusal or the host's settled row, can be let go. */
  canDiscardSend(itemId: string): boolean {
    return this.isRejectedInput(itemId) || settledHostRow(sessionLifeView(this.runtimeSessionId), itemId);
  }

  discardRejectedInput(itemId: string): void {
    void this._messageAction(itemId, () => this.isRejectedInput(itemId)
      ? changeRejectedSessionInput(itemId, { kind: 'discard' })
      : discardSessionLifeRow(this.runtimeSessionId, itemId));
  }

  beginMessageEdit(itemId: string): void { editRevert.beginMessageEdit(this, itemId); }

  changeMessageEdit(itemId: string, text: string): void { editRevert.changeMessageEdit(this, itemId, text); }

  /** Whether reverting to this message can also restore the files changed from it on (the provider says so per message). */
  canRestoreFiles(itemId: string): boolean { return editRevert.canRestoreFiles(this, itemId); }

  changeMessageEditRestoreFiles(itemId: string, restoreFiles: boolean): void { editRevert.changeMessageEditRestoreFiles(this, itemId, restoreFiles); }

  cancelMessageEdit(itemId: string): void { editRevert.cancelMessageEdit(this, itemId); }

  sendMessageEdit(itemId: string): Promise<void> { return editRevert.sendMessageEdit(this, itemId); }

  revertMessage(itemId: string, restoreDraft = true, restoreFiles = false): Promise<boolean> { return editRevert.revertMessage(this, itemId, restoreDraft, restoreFiles); }

  /**
   * A confirmed revert is in the record (a rewind line) and the journal: the timeline drops those turns as it reads
   * them, and this asks for that read now. A side chat reads its runtime's page again: its old cursors are void.
   * @internal Called by `revertMessage` in acp-chat-store-edit.ts.
   */
  async _readRevertedHistory(generation: number, session: AcpLiveSession): Promise<boolean> {
    if (this._history) {
      await this._history.catchUp();
      return !this._disposed && this.session === session && generation === this._historyGeneration;
    }
    const history = await session.getHistory(undefined, 100);
    if (!history.success) throw history.error;
    if (this._disposed || this.session !== session || generation !== this._historyGeneration) return false;
    runInAction(() => batch(() => {
      this._takeRuntimePage(history.data);
      this.chatState.transcript.history.seed(this._composedHistory());
      this.chatState.transcript.activeTurn.set(session.activeTurn.current());
      this._syncMessageCount();
    }));
    return true;
  }

  /** A side chat's runtime page, read when it attaches or after a revert, becomes the whole of its history. */
  private _takeRuntimePage(page: HistoryPage): void { historyWindow.takeRuntimePage(this, page); }

  get affordances(): AgentAffordances {
    const state = this.session?.sessionState.current();
    // #6448:composer 的「在跑」= agent 在干活(发送改排队、立即发送要先打断、乐观消息不插)。只剩后台子代理的
    // park 不是 —— owner 定 park 照收投递,❌ 用 `isGenerating`(它把后台子代理也算进去,打的字会被压到后台跑完)。
    // 后台任务各自在后台面板里停;`isBusy` 保留「这条会话还有东西在跑」的宽口径。
    const agentWorking = agentIsWorking(state);
    // `pendingPrompt` is solid-js state: a mobx computed reading only it caches against a dependency that never
    // invalidates (see `promptHistory`). Its writers here bump `transcriptRevision` (`_syncMessageCount`), the
    // dependency the store's other solid readers take too (background-task-rosters, session-edited-files).
    void this.transcriptRevision;
    const delivery = this.chatState.session.state.pendingPrompt?.delivery;
    const startingDrawn = !!this._nextTurnStart;
    // The input's delivery reads as the bubble draws it (`inputSendLook`, one source). Taken by its host, its turn is the
    // agent's: a stop reaches it. Still on its way ('sending'), nothing runs yet: a stop has nothing to reach (it would only
    // fail against a machine that may not even answer), but a new input still queues behind it.
    const look = inputSendLook(delivery);
    const canCancel = agentWorking || startingDrawn || look === 'delivered';
    return {
      isWorking: canCancel || look === 'sending',
      isBusy: state?.isGenerating ?? false,
      hasPendingPermission: (state?.pendingPermissions.length ?? 0) > 0,
      canSubmit: !this.reverting && !this.messageEdit && (state?.canSubmit ?? true),
      canCancel,
    };
  }

  /**
   * @@@next-turn-start - the one answer to "is the next turn still starting", read by its live line (the inputs' `starting`
   * and the turn's, `setTurnStarting`) and by the composer (`isWorking`, `canCancel`) alike (gugu-dev#2316). The host's
   * start phase says which step; past it, the turn drawn next (this page's own input, a row the host holds, or a running
   * turn with only the person's words) is starting until this page sees its agent's lifecycle work: before this page holds
   * the host's session at all (a new session's host has not taken its input yet; the host is up but this page has not
   * attached), and between ready and working. ❌ 「执行中」 over an idle composer in those frames. A failed, stopping,
   * archived or held session says so itself; a turn the agent answered in is never starting again. A host without a life
   * view leaves only the lifecycle and the turn to say it. Starting with its message drawn is running: the composer stops
   * it (`stop` asks the host), as in any turn.
   */
  private get _nextTurnStart(): PendingPrompt['starting'] {
    const view = sessionLifeView(this.runtimeSessionId);
    const phase = startPhase(view);
    if (phase || (view && (view.hold !== null || (view.kind !== 'dormant' && view.kind !== 'ready')))) return phase;
    const state = this.session?.sessionState.current();
    if (state && state.lifecycle !== 'ready' && state.lifecycle !== 'starting' && state.lifecycle !== 'replaying') return undefined;
    // Ready but not working yet: the start went through its last step, so the line stays on it and never falls back.
    const head = view?.resumes ? 'restoring' : 'starting';
    const next: PendingPrompt['starting'] = view?.kind === 'ready' ? `${head}:session` : head;
    const turn = this.runningTurn;
    if (turn) return turn.items.every(item => item.kind === 'message' && item.role === 'user') ? next : undefined;
    void this.transcriptRevision; // `pendingPrompt` is solid-js state: see `affordances`.
    const delivery = this.chatState.session.state.pendingPrompt?.delivery;
    const ownDrawn = this.transcriptPendingId !== null && delivery?.state !== 'waiting' && inputSendLook(delivery) !== 'failed';
    return ownDrawn || this._creationDispatch || view?.pending.items.some(row => !row.waits && row.state !== 'failed' && row.state !== 'unknown') ? next : undefined;
  }

  /**
   * 这条会话有没有前文 —— 判据不在这里,在 `sessionHasPriorContext`(spec session-graph:
   * 「有没有前文」只有一个属主,三种创建来源同权)。
   *
   * ⚠️ 这里曾经只读 `firstUtterance`,而那是**新建**独有的字段:分叉与导入按设计不写它。
   * 于是一条 fork 出来的会话「没有首轮」被读成了「还没开始」,它的侧边聊天整块画成创建页
   * (#5425 实测)。运行时分叉(侧边聊天)自己也是有前文的:它按构造分叉自一条活着的
   * provider 会话,所以把那个来源 id 一并交给同一个判据回答,❌ 不在这里为 fork 另开一支。
   */
  private get hasPriorContext(): boolean {
    const session = sessionRegistry
      .get(this.sessionId)
      ?.sessions.get(this.sessionId)?.data;
    return sessionHasPriorContext({
      firstUtterance: session?.firstUtterance,
      providerSessionId: session?.providerSessionId,
      // 运行时分叉自己带着来源 provider 会话;源会话行那份是它没有时的来处。
      forkFromProviderSessionId:
        this.runtimeView?.forkFromProviderSessionId ?? session?.forkFromProviderSessionId,
    });
  }

  /**
   * 「还没开始」不是「空」。刚建出来的会话，首轮已经在路上、只是还没进 transcript —— 这一小段里若按
   * 「没有消息 = 空」判，就会把「今天我们做点什么？」这块占位页摆到一个刚说完话的人面前，闪一下再消失。
   * 占位页是给真正空白会话的兜底，走到它本身就说明前面判错了。
   */
  get isEmpty(): boolean {
    return !this.historyLoading && this.messageCount === 0 && !this.hasPriorContext;
  }

  /** A persisted conversation can have prior context while its first visible page is still loading. */
  get showHistoryLoading(): boolean {
    return this.historyLoading && this.messageCount === 0 && this.loadError === null;
  }

  /**
   * The page's failed state is the session-life view's alone, whatever path opened the page (start, parked, attached):
   * a failed view newer than the last retry says why; opening it never starts it again, only `retry` does.
   */
  get loadError(): AcpLoadError | null {
    const failure = this._lifeFailure();
    return failure ? toLoadError(lifeFailureError(failure), machineRegistry.machineOf(this.runtimeSessionId)) : this._loadError;
  }

  /** Where the shown failed start stopped (stage, and the engine step inside `channel`); null when it is not a failed start. */
  get startFailureAt(): { at: StageName; step?: AcpStartStage | null } | null {
    const failure = this._lifeFailure();
    return failure?.at ? { at: failure.at, step: failure.step } : null;
  }

  set loadError(error: AcpLoadError | null) {
    this._loadError = error;
  }

  /** The queue's head, still on its way, is the next turn: the transcript draws it (and its placeholder header) there. */
  private _drawLifeHead(view: LifeView | null): void {
    if (this._attachWhenReady && view?.kind === 'ready') {
      this._attachWhenReady = false;
      void this._open();
    }
    runInAction(() => { this._creationDispatch = this._startingCreation(view); });
    const sender = queuedSessionInputs(this.runtimeSessionId);
    if (!isDeepEqual(this._senderInputs, sender)) runInAction(() => { this._senderInputs = sender; });
    this._projectLifeHead(view, sender);
  }

  // Life drops an accepted row before the live session necessarily shows working (#2302). Bridge only the
  // dispatch we saw on the creating page. An old accepted receipt can outlive a turn; it proves nothing here.
  private _startingCreation(view: LifeView | null): string | null {
    if (view?.kind !== 'ready' || view.hold !== null || view.resumes || this.runtimeView || this.runningTurn) return null;
    if (!this._creationDispatch && !view.pending.items.length) return null;
    const state = this.session?.sessionState.current();
    if (state && (state.lifecycle !== 'ready' || state.lastTurnOutcome !== 'none' || state.isGenerating)) return null;
    const page = getSessionPageStore(this.projectId, this.sessionId);
    if (!page?.bornHere) return null;
    // The stand-in mirrors the first words, not an actual completed turn.
    if (this.chatState.transcript.state.committedTurns.some(turn => turn.id !== `stand-in-${this.sessionId}`)) return null;
    const id = creationMessageId(page.data, 0);
    const row = view.pending.items.find(item => item.messageId === id);
    if (row) return row.state === 'dispatching' && !row.waits ? id : null;
    return this._creationDispatch === id ? id : null;
  }

  private _projectLifeHead(view: LifeView | null, sender: readonly SessionInput[]): void {
    const session = this.chatState.session;
    const prior = session.state.pendingPrompt;
    const starting = this._nextTurnStart;
    // A row drawn as its failed turn (`_drawQueuedTurns`) has that turn as its one owner.
    const asTurns = this.chatState.transcript.state.activeTurnSnapshot ? new Set<string>()
      : new Set(this._queuedTurnRows(view).wanted.map(item => item.rowId));
    // The drawn ordinary input first: every other one its host does not hold yet is drawn after it (`projectSenderSessionInputs`).
    const ordinary = this._projectOrdinaryLifeInput(session, prior, sender, view, starting);
    this._projectIncomingLifeInputs(session, sender, view, starting, asTurns);
    const drawn = this.transcriptPendingId;
    runInAction(() => {
      if (!ordinary) this._settleDrawnLifeInput(session, view, drawn);
      this._drawQueuedTurns(view);
    });
  }

  private _projectIncomingLifeInputs(
    session: ChatState['session'],
    sender: readonly SessionInput[],
    projectionView: LifeView | null,
    starting: PendingPrompt['starting'],
    asTurns: ReadonlySet<string>,
  ): void {
    const transcriptState = this.chatState.transcript.state;
    const turns = [...transcriptState.committedTurns, ...(transcriptState.activeTurnSnapshot ? [transcriptState.activeTurnSnapshot] : [])];
    const projections = new Set(this.failedRowIds.map(failedTurnId));
    const nativeTurns = turns.filter(turn => !projections.has(turn.id));
    // A host that draws its held messages in the timeline is their one writer (`hostEmitsInserts`): the page draws only
    // the sender's own copies. Otherwise the page draws the host's rows while it holds them.
    const hostRows = this._hostEmitsInserts() ? [] : hostRowPrompts(projectionView, nativeTurns, starting, this.canLoadOlderHistory)
      .filter(input => !asTurns.has(input.id));
    const incoming = [...hostRows, ...projectSenderSessionInputs(sender, projectionView?.pending.items ?? [], nativeTurns, session.state.pendingPrompt?.id ?? null)];
    if (!isDeepEqual(session.state.pendingMessages, incoming)) runInAction(() => {
      session.setPendingMessages(incoming);
      this._syncMessageCount();
    });
  }

  private _projectOrdinaryLifeInput(
    session: ChatState['session'],
    prior: ChatState['session']['state']['pendingPrompt'],
    sender: readonly SessionInput[],
    view: LifeView | null,
    starting: PendingPrompt['starting'],
  ): boolean {
    const ordinarySender = sender.filter(row => row.admission !== 'rejected');
    const newOrdinaryInput = ordinarySender.some(row => row.queued === false && !view?.pending.items.some(host => host.messageId === row.id));
    const stoppedOnHost = view?.hold === 'user-stop' && view.pending.items.some(row => row.messageId === prior?.id);
    if ((!stoppedOnHost || newOrdinaryInput) && (prior?.delivery || ordinarySender.some(row => row.queued === false))) {
      const transcript = this.chatState.transcript.state;
      const pending = projectSessionPendingInput(prior, sender, view?.pending.items ?? [],
        [...transcript.committedTurns, ...(transcript.activeTurnSnapshot ? [transcript.activeTurnSnapshot] : [])], this._hostEmitsInserts());
      runInAction(() => {
        // Once the host holds it, its row draws it, not this copy.
        this.transcriptPendingId = pending?.id ?? ordinarySender.find(row => row.queued === false && !view?.pending.items.some(host => host.messageId === row.id))?.id ?? null;
        const next = pending ? { ...pending, starting } : null;
        if (!isDeepEqual(prior, next)) {
          session.setPendingPrompt(next);
          this._syncMessageCount();
        }
      });
      return true;
    }
    return false;
  }

  private _settleDrawnLifeInput(
    session: ChatState['session'],
    view: LifeView | null,
    drawn: string | null,
  ): void {
    const shown = session.state.pendingPrompt;
    // The host holds it: its row draws it from here (`hostRowPrompts`), whoever drew it before. A host that draws it in its
    // timeline does so later, by another channel: the copy stays until the timeline takes it over (`_seedFromTimeline`).
    if (shown && !this._hostEmitsInserts() && view?.pending.items.some(item => item.messageId === shown.id)) { session.setPendingPrompt(null); this._syncMessageCount(); }
    else if (drawn && shown?.id === drawn) {
      // Not held yet: its turn is on its way to this page, and takes it over when it lands (no empty frame between).
      const next = { ...shown, starting: this._nextTurnStart, held: false };
      if (!isDeepEqual(shown, next)) session.setPendingPrompt(next);
    }
    // An accepted row whose turn already finished before this page saw it: history has it, nothing will take it over.
    const landed = session.state.pendingPrompt;
    if (landed && !landed.held && landed.sentAt !== undefined
      && this.chatState.transcript.state.committedTurns.some(turn => turn.startedAt !== undefined && turn.startedAt >= landed.sentAt!)) {
      session.setPendingPrompt(null);
      this._syncMessageCount();
    }
    // Drawn here until its turn or its host row takes it over.
    if (drawn && session.state.pendingPrompt?.id !== drawn) this.transcriptPendingId = null;
  }

  /** A row came on screen from behind a fold of a turn another machine sent folded: read that turn whole (`folded-pages`). */
  fillHeldTurn(itemId: string): void {
    this._history?.fillHeld(itemId);
  }

  /**
   * Inputs a failed start held stay where their turn belongs. Host custody owns them; these projections leave when the
   * host resumes and redraw after a history seed, without replacing a turn already running. (Inputs the person's stop
   * held are waiting messages: the queue above the composer draws them, `waitingInQueue`.)
   */
  private _drawQueuedTurns(view: LifeView | null): void {
    const transcript = this.chatState.transcript;
    const turns = () => transcript.state.committedTurns;
    const live = transcript.state.activeTurnSnapshot;
    const { failed, wanted } = this._queuedTurnRows(view);
    const wantedIds = new Set(wanted.map(item => item.turnId));
    const previousIds = this.failedRowIds.map(failedTurnId);
    const removed = new Set(previousIds.filter(id => !wantedIds.has(id)));
    if (removed.size) {
      // A seed clears the active turn by contract: one that landed in the meantime stays.
      batch(() => {
        transcript.history.seed(turns().filter(turn => !removed.has(turn.id)));
        if (live) transcript.activeTurn.set(live);
      });
      this._syncMessageCount();
    }
    this.failedRowIds = this.failedRowIds.filter(id => wantedIds.has(failedTurnId(id)));
    if (live) return;
    this.failedRowIds = failed.map(row => row.messageId);
    let appended = false;
    for (const item of wanted) {
      if (turns().some(turn => turn.id === item.turnId)) continue;
      const row = view?.pending.items.find(row => row.messageId === item.rowId);
      if (!row) continue;
      transcript.history.append([{
        id: item.turnId,
        seq: (turns().at(-1)?.seq ?? -1) + 1,
        initiator: row.kind === 'ordinary' ? 'user' : 'agent',
        ...(row.sentAt !== undefined ? { startedAt: row.sentAt } : {}),
        // Preserve the envelope for deliveries, just as the real transcript does.
        items: [{ kind: 'message', id: item.rowId, seq: 0, role: 'user', text: row.text }],
        outcome: item.outcome,
      } as TranscriptTurn]);
      appended = true;
    }
    if (appended) this._syncMessageCount();
  }

  /** Whether this session's host draws the messages it holds in its timeline (`hostEmitsInserts`). A side chat has no timeline. */
  private _hostEmitsInserts(): boolean {
    if (this.isTransient) return false;
    const machine = machineRegistry.machineOf(this.runtimeSessionId);
    return hostEmitsInserts('acp', machine === null ? { local: true } : { appVersion: machineClient(machine)?.hello()?.appVersion ?? null });
  }

  private _queuedTurnRows(view: LifeView | null) {
    // A host that draws its held messages draws these in the timeline too, as failed (`lifeInserts`).
    const failed = view && !view.awaitsPerson && lifeHoldIsFailure(view.hold) && !this._hostEmitsInserts()
      ? [...view.pending.items].filter(row => row.state === 'queued' || row.state === 'dispatching').sort((a, b) => a.seq - b.seq) : [];
    const wanted = failed.map(row => ({ rowId: row.messageId, turnId: failedTurnId(row.messageId), outcome: { kind: 'error', reason: 'send_failed' } as const }));
    return { failed, wanted };
  }

  private _lifeFailure(): LifeView['failure'] {
    const view = sessionLifeView(this.runtimeSessionId);
    return view?.kind === 'failed' && view.version > this._lifeRetriedVersion ? view.failure : null;
  }

  bootstrap(): void {
    // Retained tabs do not open again. Retry only a refused replacement watch on activation, not the session.
    if (this._parkReplacement === 'retry') this._replaceParkWatch();
    if (this._transcriptReleased) {
      this._reloadReleasedTranscript();
      return;
    }
    if (this._bootstrapped || this._awaitingRegistration) return;
    // @@@creation-before-the-host - a session this page created, before the host has prepared it (it is drawn as its
    // usual page from the send, ❌ a spinner page): draw its first message as the host's first pending row will be (same
    // id, creationMessageId; starting) from the optimistic data alone, and open nothing — no timeline, no life read, no
    // start. The host mounts the session while preparing its workspace (DefaultSessionSeeder); talking to it before that
    // finds it not mounted. Prepared, it bootstraps as any session: the host's row takes the drawn one over by its id.
    const page = this.runtimeView ? undefined : getSessionPageStore(this.projectId, this.sessionId);
    if (page && preparingBornHere(page)) {
      this._drawCreationTurn(page.data);
      this._awaitingRegistration = when(
        // A creation or preparation that fails says so on the page and opens nothing; its retry still ends here.
        () => {
          const state = getSessionPageStore(this.projectId, this.sessionId)?.state;
          return state === undefined || state === 'provisioned';
        },
        () => {
          this._awaitingRegistration = null;
          if (!this._disposed && getSessionPageStore(this.projectId, this.sessionId)) this.bootstrap();
        },
      );
      return;
    }
    this._bootstrapped = true;
    if (this._disposed) return;
    // One observer for the store's lifetime: reads the view at open and ends loading once it says failed.
    this._unwatchLife = reaction(() => this._lifeFailure(), (failure) => {
      if (!failure) return;
      this.historyLoading = false;
      this._syncMessageCount();
    }, { fireImmediately: true });
    // Loaded or reconciled history replaces what is drawn from the queue: redraw it.
    this._unwatchLifeHead = reaction(() => [sessionLifeView(this.runtimeSessionId), this.transcriptRevision, this.historyLoading, this._nextTurnStart] as const,
      ([view]) => this._drawLifeHead(view), { fireImmediately: true });
    this._unwatchSenderInputs = subscribeSessionInputs(() => this._drawLifeHead(sessionLifeView(this.runtimeSessionId)));
    this._unwatchTurnStarting = reaction(() => this._nextTurnStart,
      (starting) => this.chatState.session.setTurnStarting(starting ?? null), { fireImmediately: true });
    void this._open();
  }

  /** The first message of a session the host has not prepared yet: its host row draws it once the host holds it. */
  private _drawCreationTurn(data: Session): void {
    const text = data.firstUtterance;
    if (!text) return;
    const id = creationMessageId(data, 0);
    const sentAt = data.createdAt ? Date.parse(data.createdAt) : undefined;
    runInAction(() => {
      this.transcriptPendingId = id;
      this.chatState.session.setPendingPrompt({ id, text, ...(sentAt !== undefined && Number.isFinite(sentAt) ? { sentAt } : {}), starting: 'starting', held: true });
      this._syncMessageCount();
    });
  }

  retryPendingInput(itemId: string): void {
    if (sessionLifeView(this.runtimeSessionId)?.pending.items.some(row => row.messageId === itemId && row.resendable)) {
      void retryUnknownSessionInput(this.runtimeSessionId, itemId);
      return;
    }
    if (this.chatState.session.state.pendingMessages.some(input => input.id === itemId && input.delivery?.state === 'unknown')) return;
    if (this.isRejectedInput(itemId)) {
      void this._messageAction(itemId, () => changeRejectedSessionInput(itemId, { kind: 'retry' }));
      return;
    }
    void this._messageAction(itemId, async () => {
      await retrySessionInput(itemId);
      if (sessionLifeView(this.runtimeSessionId)?.kind === 'failed') await startSessionLife(this.runtimeSessionId);
    });
  }

  /**
   * 放掉这条会话的转录 —— 它不在屏上,也不在最近看过的那几条里(`KEPT_HIDDEN_TRANSCRIPTS`)。
   *
   * 为什么要放:tab 的资源跟着会话活到删除为止,于是**打开过的每一条会话**都把最新那一页(还有之后聊的
   * 每一轮)留在渲染进程里,并且每提交一轮就把它们整段重读一遍(`_refreshHistory`)。主人本机的
   * 实际数据:一页中位 1.3MB、p90 6.6MB、最大 62MB,其中八成是工具输出。
   *
   * 记录在 agent 那里,一个字都不丢:下一次上屏(`bootstrap`)照首次打开那样重读时间线。
   * 活会话**照挂**:旁听口(别的机器上冒出的端口,d22)读的是这里提交的那一轮,❌ 跟着一起断。
   * 切回去等于重新打开:落在最新那一页上。
   */
  releaseTranscript(): void {
    if (
      this._transcriptReleased
      || this._disposed
      || !this._bootstrapped
      || this.isTransient
      || this._visualEvidenceOverride
      // 正挂在屏上(分屏时最近看过的那几条之外也可能在屏上),或者开场 / 重读还在途。
      || this._view !== null
      || this.historyLoading
      || this._bootstrapsInFlight > 0
      || this._opening > 0
    ) {
      return;
    }
    this._transcriptReleased = true;
    this.chatState.scroll.set({ kind: 'tail' });
    this.chatState.session.setPendingMessages([]);
    this._resetHistoryState();
    this._history?.close();
    const activeTurn = this.chatState.transcript.state.activeTurnSnapshot;
    this.chatState.transcript.history.seed([]);
    // What was parsed from the transcript goes with it: kept, it held every opened session's parsed page until deletion.
    this.chatState.parseCaches.clearAll();
    // seed 按约定会清掉 activeTurn;还在跑的那一轮留着 —— 它提交时旁听口要读它。
    if (activeTurn) this.chatState.transcript.activeTurn.set(activeTurn);
    // 回来时先是「加载中」,❌ 空会话的占位页。
    this.historyLoading = true;
    this._syncMessageCount();
  }

  private _reloadReleasedTranscript(): void {
    this._transcriptReleased = false;
    // The timeline is the whole of the history, running or not: read it again. A live session stays attached; a
    // stopped one stays stopped (#6497、#980) —— 下一次发消息才起。A side chat holds no timeline to read again.
    if (this._disposed || !this._history) return;
    this.historyLoading = true;
    this.loadError = null;
    this._resetHistoryState();
    const generation = this._historyGeneration;
    const openingAtStart = this._linkOpenings;
    void this._openHistory(generation).then(() => {
      if (this._disposed || generation !== this._historyGeneration) return;
      runInAction(() => {
        this.historyLoading = false;
        this._syncMessageCount();
      });
    }, (error: unknown) => {
      if (this._disposed || generation !== this._historyGeneration) return;
      void this._openFailed(error, generation, openingAtStart, true);
    });
  }

  retry(): void {
    if (this.loadError) this._retry(this._reopenOnRetry ? 'open' : 'start');
  }

  startAfterRestart(): void {
    this._retry('start');
  }

  /**
   * `open`:上一次失败出在打开那一步(读不到它在不在跑),再打开一次 —— ❌ 借「再试一次」把它起起来(#980);
   * `start`:上一次失败出在起它的那一步(或这一下就是要起它:停着时发了一句),重新起。
   */
  private _retry(mode: 'open' | 'start'): void {
    if (this.historyLoading) return;
    this._unsubs.splice(0).forEach((unsub) => unsub());
    this.session?.dispose();
    this.session = null;
    this._closedByHost = false;
    this._storedQueue = [];
    this._storedQueueGeneration += 1;
    this.historyLoading = true;
    this.loadError = null;
    this._lifeRetriedVersion = sessionLifeView(this.runtimeSessionId)?.version ?? 0;
    this._reopenOnRetry = false;
    void (mode === 'open' ? this._open() : this._runBootstrap({ retry: true }));
  }

  /**
   * 宿主停掉这条会话之后又把它起起来了(重开换模型 / 改 MCP 开关、定时到点、投递唤醒),重新挂上去 ——
   * 由 `_onSessionClosedByHost` 留着的那个句柄重新 seed 时调,不管是谁起的。
   *
   * ⚠️ 少了这一步,界面停在停掉之前:`model` / `modelOptions` 读自 `this.session.config`,而停掉时 `session` 已置空
   * (2026-09-07 隔离栈实测「点了确认,composer 上还是旧模型」;10-19「定时回合跑着,任务页不动」)。
   * ❌ 不在这里"把新模型写进本地状态" —— 那是拿我们自己的说法冒充运行时事实。重挂一次,让活会话自己报它现在是什么。
   */
  reattachAfterHostReload(): void {
    if (this._disposed || !this._bootstrapped) return;
    this._modelSettingRecovery = this.modelSettingError !== null;
    this._unsubs.splice(0).forEach((unsub) => unsub());
    this.session?.dispose();
    this.session = null;
    this._closedByHost = false;
    this._storedQueue = [];
    this._storedQueueGeneration += 1;
    this.loadError = null;
    // ⚠️ `attachOnly` —— **重新附着,不是再建立一次**(#5550)。
    // 宿主刚刚完整地「停 → 改记录 → 起」过一次,那就是这次操作的**那一次**建立;
    // 这里再走一遍 start 的话,一次用户操作就产生两次建立,而第二次在运行时里
    // 什么都不做(`SessionManager.start` 对已存在的会话直接返回)、在主进程里却会
    // 把凭据轮换一遍 —— 于是先起来的那个适配器手里那张票当场作废,用户的下一句 401。
    // 实测(2026-09-13 mac1):点一次「Restart and continue」= 两次 start,相隔 1.148s,
    // 第一次签的 `47f1134e` 被第二次撤销 ⇒ 下一句 `Failed to send / prompt_failed`。
    void this._runBootstrap({ attachOnly: true });
  }

  bindView(view: ChatView | null): void {
    this._view = view;
  }

  installVisualEvidenceFixture(
    turns: TranscriptTurn[],
    collapsedIds: string[],
    terminals: {
      terminalId: string;
      outputText?: string;
      exitStatus?: { exitCode: number | null; signal: string | null };
    }[] = []
  ): void {
    if (!import.meta.env.DEV) {
      throw new Error('session chat visual evidence fixtures are available only in dev builds');
    }
    this._visualEvidenceOverride = true;
    this._setParkWatch(null);
    this._unsubs.splice(0).forEach((unsub) => unsub());
    this.session?.dispose();
    this.session = null;
    this.chatState.transcript.history.seed(turns);
    this.chatState.session.setTerminals(terminals.map(terminal => ({
      terminalId: terminal.terminalId, owner: 'agent', canKill: false,
      command: '', args: [], cwd: '', truncated: false,
      output: terminal.outputText ?? '', exitStatus: terminal.exitStatus ?? null,
    })));
    for (const id of collapsedIds) this.chatState.viewState.setCollapsed(id, true);
    this.historyLoading = false;
    this.loadError = null;
    this.messageCount = turns.reduce((count, turn) => count + turn.items.length, 0);
  }

  /**
   * @@@sessionpage layout — timeline-scrubber jump (spec session-page 会话页):
   * pin the given transcript item flush to the viewport top, same mechanism as
   * the pending-prompt pin in submitPrompt below.
   */
  scrollToItem(itemId: string): void {
    const pinMode = pinTopMode(itemId);
    this._view?.setScrollMode(pinMode);
    this.chatState.scroll.set(pinMode);
  }

  /**
   * 取会话；不在时**响亮失败**并返回 null。
   *
   * #3500：`this.session?.doSomething()` 这种写法在会话不在时整条短路 ——
   * 不发、不报错、连 `.then(… && toast)` 都一起消失。**`?.` 在这里是一个语法级的 fallback**，
   * 与本仓 fail loud 铁律直接冲突：调用点假设那件事发生了，而它没有。
   *
   * ⚠️ 这不是要清掉所有 `?.`：**读取型无害**（`this.session?.usage.current() ?? null`
   * 拿不到就是 null，调用方会处理）；**产生副作用的调用型才是嫌疑** ——
   * 目标不在时"这件事没发生"，而用户以为发生了。
   *
   * 调用点拿到 null 后必须自己**回滚已经做出的乐观改动**，否则用户会看到一条
   * 停在屏幕上、实际一个字节没发出去的消息。
   *
   * @internal Also called by acp-chat-store-settings.ts.
   */
  _requireSession(failureTitle: AcpFailureTitle): AcpLiveSession | null {
    const session = this.session;
    if (!session) {
      this._toastError(failureTitle, new Error('ACP session is not connected'));
      return null;
    }
    return session;
  }

  /**
   * Both sends take the one custody path (sender outbox → host session_pending), persisted session or side chat;
   * the host decides whether the input runs now or queues. `insert`: sent while the agent works to go now, not wait.
   */
  async submitPrompt(text: string, attachments: AcpPromptAttachment[] = [], submissionId: string = crypto.randomUUID(), annotations: TurnAnnotation[] = [], insert = false, onAccepted?: () => void): Promise<void> {
    const failure = messageFailureNotice(['acp', machineRegistry.machineOf(this.runtimeSessionId) ?? 'local', this.runtimeSessionId, submissionId]);
    const attempt = failure.begin();
    try {
      if (this.reverting || this.messageEdit) throw new Error('A message is being edited; send or cancel the edit first');
      await sendThroughCustody(this, text, attachments, annotations, insert, onAccepted);
      attempt.succeeded();
    } catch (error) {
      // The one toast of a failed send; the caller keeps its words.
      this._toastError('acpFailure.sendMessage', error, undefined, attempt);
      throw error;
    }
  }

  setDraftText(text: string): void {
    this.renewDraftSubmission();
    if (text === this.draftText) return;
    this.draftAwaitingSlot = true;
    this.draftText = text;
    this._draftRev += 1;
    this._pendingDraftRev = this._draftRev;
    this._scheduleDraftWrite(text, this._draftRev);
  }

  stop(): void {
    const session = this.session;
    const life = sessionLifeView(this.runtimeSessionId);
    if (!session || (life && lifeIsStarting(life))) {
      void stopSessionLife(this.runtimeSessionId).catch((error: unknown) => this._toastError('acpFailure.stop', error));
      return;
    }
    void session
      .cancelTurn()
      .then((result) => {
        if (!result.success) this._toastError('acpFailure.stop', result.error);
      })
      .catch((error: unknown) => this._toastError('acpFailure.stop', error));
  }

  /**
   * 停掉一个后台子智能体(面板那张卡上的「停止」,#5117)。传派发它那次调用的 tool_use id。
   * 停成了由供应商的 stopped 通知落定(转录成「子智能体已停止」、卡随之撤),这里不预演。
   */
  stopSubagent(launchToolCallId: string): void {
    const session = this._requireSession('acpFailure.stop');
    if (!session) return;
    void session
      .stopBackgroundTask(launchToolCallId)
      .then((result) => {
        if (!result.success) this._toastError('acpFailure.stop', result.error);
      })
      .catch((error: unknown) => this._toastError('acpFailure.stop', error));
  }

  private _sessionRecord() {
    return sessionRegistry.get(this.sessionId)?.sessions.get(this.sessionId)?.data;
  }

  // Live settings: the bodies live in acp-chat-store-settings.ts; these delegates keep the annotations and `this`.
  setModel(model: string): Promise<LiveSettingOutcome> { return settings.setModel(this, model); }

  setMode(modeId: string): Promise<LiveSettingOutcome> { return settings.setMode(this, modeId); }

  setEffort(effort: string): Promise<LiveSettingOutcome> { return settings.setEffort(this, effort); }

  /** A custom model's Fast is the session record itself: the model forwarder reads it on the next request, no harness round-trip. */
  setCustomFastMode(enabled: boolean): Promise<LiveSettingOutcome> { return settings.setCustomFastMode(this, enabled); }

  setFastMode(enabled: boolean): Promise<LiveSettingOutcome> { return settings.setFastMode(this, enabled); }

  /**
   * Answer a pending request the one way every end answers it: the host timeline settles it (who answered, which option,
   * the note) and delivers the decision, so the answered record is the same whichever device answered. `note`: words sent
   * with a denial; a note the host could not send comes back to the draft.
   */
  resolvePermission(requestId: string, optionId: string, note?: string): Promise<void> {
    const sessionId = this.runtimeSessionId;
    const waitKind = this.permissionQueue.find((request) => request.requestId === requestId)?.waitKind;
    return rpcOn(machineRegistry.machineOf(sessionId)).sessionTimeline
      .sessionRespond({
        conversationId: sessionId, itemId: requestId, kind: waitKind === 'question' ? 'question' : 'permission', optionId,
        by: 'desktop', ...(note ? { note } : {}),
      })
      .then((result) => {
        if (result.ok) return;
        if (note && result.error.code === 'note_not_sent') this.setDraftText([this.draftText.trim(), note].filter(Boolean).join('\n'));
        this._toastError('acpFailure.resolvePermission', new Error(result.error.message));
      })
      .catch((error: unknown) => this._toastError('acpFailure.resolvePermission', error));
  }

  // Queued prompts: the bodies live in acp-chat-store-queue.ts; these delegates keep the annotations and `this`.
  editQueuedPrompt(id: string, text: string, queueEdit?: QueuedPromptEdit | null): Promise<boolean> { return queue.editQueuedPrompt(this, id, text, queueEdit); }

  beginQueuedPromptEdit(id: string): Promise<void> { return queue.beginQueuedPromptEdit(this, id); }

  changeQueuedPromptEdit(text: string): void { queue.changeQueuedPromptEdit(this, text); }

  finishQueuedPromptEdit(text: string | null): Promise<void> { return queue.finishQueuedPromptEdit(this, text); }

  deleteQueuedPrompt(id: string): void { queue.deleteQueuedPrompt(this, id); }

  reorderQueuedPrompts(ids: string[]): void { queue.reorderQueuedPrompts(this, ids); }

  /** 立即发送:能插话的家插进当前回合,否则先停当前回合(宿主判定)。 */
  sendQueuedPromptNow(id: string): void { queue.sendQueuedPromptNow(this, id); }

  exportTranscript(kind: 'parsed' | 'raw'): void {
    void this._exportTranscript(kind);
  }

  dispose(): void {
    if (this._queueEditTimer !== null) clearTimeout(this._queueEditTimer);
    this._queueEditTimer = null;
    if (this._disposed) return;
    this._disposed = true;
    this._awaitingRegistration?.();
    this._awaitingRegistration = null;
    this._attachmentAbort?.abort();
    this._history?.close();
    if (this._draftTimer !== null) {
      window.clearTimeout(this._draftTimer);
      this._draftTimer = null;
    }
    this._unsubs.splice(0).forEach((unsub) => unsub());
    this._unwatchLife?.();
    this._unwatchLife = null;
    this._unwatchLifeHead?.();
    this._unwatchLifeHead = null;
    this._unwatchTurnStarting?.();
    this._unwatchTurnStarting = null;
    this._unwatchSenderInputs?.();
    this._unwatchSenderInputs = null;
    this._setParkWatch(null);
    this._unwatchMachineLink?.();
    this._unwatchMachineLink = null;
    for (const wake of [...this._linkWaiters]) wake();
    // A side chat ends with its page; one whose fork entry never opened has nothing to end.
    void this._forkOpened?.then(
      () => endSessionLife(this.runtimeSessionId).catch((error: unknown) => this._toastError('acpFailure.stop', error)),
      () => undefined,
    );
    this.session?.dispose();
    this.chatState.dispose();
  }

  /**
   * 每次开场前把历史相关的状态清回初值(#5381 评审 #4)。
   *
   * `retry()` / `reattachAfterHostReload()` 都会重跑开场;不清的话,上一次翻出来的旧页和这次新读的
   * 库页之间会断档(中间又聊了几轮),游标重置后再往上翻又和旧页重叠 —— 同一批回合出现两遍。
   */
  private _resetHistoryState(): void {
    this._historyGeneration += 1;
    this._runtimeTurns = [];
    this._runtimeCursor = null;
    this._runtimeCount = 0;
    this._runtimeWindowStartSeq = 0;
    this._olderHistoryTurns = [];
    this._olderCursor = undefined;
  }

  /**
   * @param attachOnly 只挂上宿主**已经建立好**的那一条,不带 start 输入。
   *
   * 两种形状的区别不是省一次 RPC:带 start 输入的那一支是「**建立**这条会话」,主进程会在它上面
   * 重算整份会话级注入(能力包、平台凭据),而凭据轮换是**一条会话一份、新的一来就撤旧的**。
   * 所以「明明不需要建立却传了 start 输入」不是冗余,是**副作用**。谁已经建立好了,谁就该被附着,
   * ❌ 不再建立一次。
   */
  private async _runBootstrap(options?: BootstrapOptions): Promise<void> {
    runInAction(() => {
      this._bootstrapsInFlight += 1;
    });
    try {
      await this._runBootstrapInner(options);
    } finally {
      runInAction(() => {
        this._bootstrapsInFlight -= 1;
        if (this._bootstrapsInFlight === 0) this.startupChoice = {};
      });
    }
  }

  /**
   * 别的机器上的会话:开始数到那台机器的线「从断变通」的次数,线断掉的那种失败在下一次变通时自动再开。
   *
   * 2026-10-27 owner 重启咕咕撞上的:开机时到 d22 的线先走咕咕云,会话照常开起来;隧道通了之后设备 RPC 换通道,
   * 开着的宿主窗口随之关掉重开(remoteSessionHost `channel resubscribed`),在途的那次起会话被拒成
   * `Wire transport disconnected`。一秒后线就重新通了,可这一侧停在「引擎没能启动」,要人点「再试一次」。
   */
  private _watchMachineLink(): void {
    if (this._unwatchMachineLink || this._disposed) return;
    const machine = machineRegistry.machineOf(this.runtimeSessionId);
    if (!machine) return;
    this._unwatchMachineLink = onMachineReconnected(machine, () => {
      this._linkOpenings += 1;
      for (const wake of [...this._linkWaiters]) wake();
      if (this.loadError?.kind !== 'connection_lost') return;
      log.info('ACP chat machine link reopened; starting the session again', { sessionId: this.sessionId, machine });
      runInAction(() => this.retry());
    });
  }

  /**
   * 起会话途中线断了:最多等 MACHINE_LINK_GRACE_MS 让它连回来。连回来了(这次开场之后变通过、此刻通着、不在换线)= true;
   * 等满了 / 会话页关了 = false。
   */
  private _awaitMachineLink(deviceId: string, openingAtStart: number): Promise<boolean> {
    const back = () => this._linkOpenings > openingAtStart && machineLinkState(deviceId) === 'open' && !machineLinkHandingOff(deviceId);
    if (back()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const finish = (value: boolean) => {
        clearTimeout(timer);
        this._linkWaiters.delete(wake);
        resolve(value);
      };
      const wake = () => {
        if (this._disposed) finish(false);
        else if (back()) finish(true);
      };
      const timer = setTimeout(() => finish(false), MACHINE_LINK_GRACE_MS);
      this._linkWaiters.add(wake);
    });
  }

  /** 开场 / 打开途中的失败归哪一种(acp-load-error)。 */
  private _loadErrorOf(error: unknown, openingAtStart: number): AcpLoadError {
    const loadError = toLoadError(error, machineRegistry.machineOf(this.runtimeSessionId));
    // 到那台机器的线这一路都通着(断的只是这一条 wire,窗口没关、也不在换线):没有「连上」可等,❌ 说「连上后会自动
    // 重新打开」—— 照旧按原话说,由人点重试。
    if (
      loadError.kind === 'connection_lost'
      && this._linkOpenings === openingAtStart
      && machineLinkState(loadError.deviceId) === 'open'
      && !machineLinkHandingOff(loadError.deviceId)
    ) {
      return toLoadError(error);
    }
    return loadError;
  }

  /**
   * #980 打开一条会话 = 把对话画出来,❌ 把它的 agent 叫起来(behavior session-page「打开会话不叫醒 agent」):
   * 点开、切到、重启后摆回来都走这里(`bootstrap`)。此前「打开」就是「起引擎」,重启后摆回的 9 条一起起、一起卡了约 7 分钟。
   *
   * 先画时间线,同时问运行时它在不在跑(会话表,不碰这条会话本身):
   *  · 在跑 ⇒ 只挂上,❌ 再建立一次(理由同 `reattachAfterHostReload`);时间线照旧跟着,挂上不再读历史。
   *  · 没在跑 / 正被宿主拉起来 ⇒ 停着(`_park`)。
   * 照旧走原来那条开场的几种见 `_opensThroughStartup`。
   */
  private async _open(): Promise<void> {
    if (this._opensThroughStartup()) {
      await this._runBootstrap();
      return;
    }
    this._reopenOnRetry = false;
    this._resetHistoryState();
    const generation = this._historyGeneration;
    this._watchMachineLink();
    const openingAtStart = this._linkOpenings;
    this._opening += 1;
    // 会话表那份是几页共用的:别的页订着时,这边还在等的这一刻它也会响 —— 那时还没有句柄,不理。
    let watch: RunningSessionWatch | null = null;
    let gone = false;
    let historyFailed = false;
    try {
      // 两件事并行:时间线读到就地上屏(`_openHistory`),不等「在不在跑」。
      // Observe a rejected read immediately, even while the runtime-list watch is still opening.
      const storedReady = this._openHistory(generation).then(
        () => null, (error: unknown) => ({ error })
      );
      const opened = await watchRunningSession(this.runtimeSessionId, {
        onChange: () => { if (watch) this._onRunningChange(watch); },
        onGone: () => { gone = true; if (watch) this._onRunningGone(watch); },
      });
      watch = opened;
      const storedFailure = await storedReady;
      if (storedFailure) { historyFailed = true; throw storedFailure.error; }
      // 这期间有人发了一句(那一句已经把它起起来了)、页关了、重新开了场:这次打开作废。
      if (this._disposed || generation !== this._historyGeneration || this._visualEvidenceOverride) {
        opened.dispose();
        return;
      }
      if (!gone && opened.phase() === 'running') {
        opened.dispose();
        void this._runBootstrap({ attachOnly: true });
        return;
      }
      this._park(opened, gone);
    } catch (error) {
      watch?.dispose();
      if (this._disposed || generation !== this._historyGeneration) return;
      await this._openFailed(error, generation, openingAtStart, historyFailed);
    } finally {
      this._opening -= 1;
    }
  }

  /**
   * 读不到「它在不在跑」= 到那台机器 / 运行时的线不通。与开场失败同一个说法与去路:线断了先在宽限里悄悄等,
   * 回来了就再打开一次;等满了才是失败那一行,线回来时(或点「再试一次」)再**打开**一次 —— ❌ 借机起它。
   */
  private async _openFailed(error: unknown, generation: number, openingAtStart: number, historyFailed = false): Promise<void> {
    const failure = this._loadErrorOf(error, openingAtStart);
    const loadError: AcpLoadError = historyFailed && failure.kind === 'generic'
      ? { kind: 'history_unavailable', message: failure.message } : failure;
    if (loadError.kind === 'connection_lost') {
      const back = await this._awaitMachineLink(loadError.deviceId, openingAtStart);
      if (this._disposed || generation !== this._historyGeneration) return;
      if (back) {
        void this._open();
        return;
      }
    }
    log.warn('ACP chat could not open its history or watch the running session', { sessionId: this.sessionId, error });
    runInAction(() => {
      this.historyLoading = false;
      this.loadError = loadError;
      this._reopenOnRetry = true;
      this._syncMessageCount();
    });
  }

  /**
   * 打开时照旧走原来那条开场(请宿主起它)的几种:
   *  · 侧边聊天:它就是为这一问开出来的运行时分叉;
   *  · 持久分叉还没分出去:分叉这一步就发生在首启;
   *  · provider 那侧的会话已失效:那条路不起,只画时间线并说原因。
   *
   * ❌ 新建会话带着第一句:那句话在建的那一刻就进了它的待发队列,是**入队**把它起起来的(宿主,同一次建任务调用里);
   * 页面照常停着、跟着会话表挂上去,队首那句由待发队列画。#2558:页面曾在这里替它起一次 —— 那次起不带那句话,
   * 附件还没放完时它先拿到引擎会话号,晚到的入队就被读成「跑过了」而丢掉,页面一片空白。
   */
  private _opensThroughStartup(): boolean {
    if (this.isTransient) return true;
    const record = this._sessionRecord();
    if (!record) return false;
    return record.providerSessionState === 'missing'
      || pendingPersistentFork(record) !== undefined;
  }

  /**
   * #980 打开时它没在跑(或正被宿主拉起来):停着 —— 与宿主停掉它之后同一个状态(`_closedByHost`,#6497)。
   *  · 时间线就是屏上那份,❌「正在启动 / 正在连接」、❌ 骨架、❌ 失败那一行;输入框照常能用,下一句经 custody 交给宿主,由宿主起它。
   *  · 宿主自己把它拉起来(投递、定时、别的设备上发的那句)⇒ 跟着运行时会话表挂上去(`_onRunningChange`),❌ 等人发一句。
   */
  private _park(watch: RunningSessionWatch, gone: boolean): void {
    runInAction(() => {
      this._setParkWatch(watch);
      this._closedByHost = true;
      this.historyLoading = false;
      this._syncMessageCount();
    });
    this._loadStoredQueue((error) => log.warn('stored queue of a parked session unavailable', { sessionId: this.sessionId, error }));
    // 读表与停下之间它可能已经起完了:那一下变化已经过去,这里补看一眼。
    // A list lost while the timeline was loading has only its last, stale phase.
    if (gone) this._onRunningGone(watch);
    else this._onRunningChange(watch);
  }

  private _setParkWatch(watch: RunningSessionWatch | null): void {
    const previous = this._parkWatch;
    this._parkWatch = watch;
    this._parkReplacement = null;
    if (previous && previous !== watch) previous.dispose();
  }

  /**
   * 停着时会话表变了:它起完了(不在 starting / replaying)就挂上去 —— 与宿主停掉之后又拉起来同一条重挂(只附着)。
   * 开场在路上(有人发了一句、正在重挂)时不动:那一次会挂上它,❌ 挂第二次。
   */
  private _onRunningChange(watch: RunningSessionWatch): void {
    if (this._disposed || this._parkWatch !== watch || watch.phase() !== 'running') return;
    if (this.session || this._bootstrapsInFlight > 0) return;
    log.info('ACP session was started by its host while parked; attaching', { sessionId: this.sessionId });
    runInAction(() => this.reattachAfterHostReload());
  }

  /** 会话表那份副本没了:还停着就重新订一份,❌ 就此再也等不到宿主拉起它。 */
  private _onRunningGone(watch: RunningSessionWatch): void {
    if (this._disposed || this._parkWatch !== watch) return;
    this._setParkWatch(null);
    this._replaceParkWatch();
  }

  private _replaceParkWatch(): void {
    let next: RunningSessionWatch | null = null;
    let gone = false;
    const pending = watchRunningSession(this.runtimeSessionId, {
      onChange: () => { if (next) this._onRunningChange(next); },
      onGone: () => { gone = true; if (next) this._onRunningGone(next); },
    });
    this._parkReplacement = pending;
    void pending.then(
      (watched) => {
        // A replacement can itself disappear before its handle arrives. Wait for activation instead of looping.
        if (gone && this._parkReplacement === pending) this._parkReplacement = 'retry';
        if (this._parkReplacement !== pending) {
          watched.dispose();
          return;
        }
        next = watched;
        this._setParkWatch(watched);
        this._onRunningChange(watched);
      },
      (error: unknown) => {
        if (this._parkReplacement !== pending) return;
        this._parkReplacement = 'retry';
        log.warn('ACP running-session list unavailable; retrying on activation', { sessionId: this.sessionId, error });
      }
    );
  }

  private _beginBootstrap(attachOnly: boolean | undefined) {
    this._closedByHost = false;
    this._reopenOnRetry = false;
    this._storedQueue = [];
    this._storedQueueGeneration += 1;
    this._watchMachineLink();
    const openingAtStart = this._linkOpenings;
    // A side chat attached again goes on from its runtime cursor; a timeline already read goes on as it is.
    const resuming = attachOnly && this._runtimeCursor != null;
    const keepHistory = this._history?.opened === true;
    if (resuming || keepHistory) this._historyGeneration += 1;
    else this._resetHistoryState();
    const generation = this._historyGeneration;
    this._attachmentAbort?.abort();
    const attachmentAbort = this._attachmentAbort = new AbortController();
    return { openingAtStart, resuming, keepHistory, generation, attachmentAbort };
  }

  private _readBootstrapHistory(generation: number, keepHistory: boolean): Promise<void> {
    // #5381 先把时间线画出来,不等引擎。侧边对话没有时间线:它是运行时分叉,没有自己的记录,历史由它的运行时供给。
    //
    // ⚠️ 读失败**不许**把会话拖垮。spec session-history-replay:「会话能用 > 历史完整」——
    // 绝不能把「少了旧消息」升级成「这个会话打不开」:报出来,照常往下走。
    //
    // 读到就地上屏(不等下面任何一步),所以哪怕起引擎这一路整条失败,用户仍然看得到自己说过的话。
    return !this._history || keepHistory
      ? Promise.resolve()
      : this._openHistory(generation).catch((error: unknown) => this._toastError('acpFailure.refreshHistory', error));
  }

  private _acceptBootstrapResume(
    clientSession: AcpLiveSession,
    generation: number,
    delta: Awaited<ReturnType<AcpChatStore['_mergeRuntimeChanges']>>,
  ): 'stale' | 'reset' | 'ready' {
    if (this._disposed || generation !== this._historyGeneration) {
      clientSession.dispose();
      return 'stale';
    }
    if (delta && 'reset' in delta) {
      // Like the phone timeline, a different host epoch invalidates the cursor.
      clientSession.dispose();
      this._runtimeCursor = null;
      return 'reset';
    }
    if (delta) throw resultError(delta.error);
    return 'ready';
  }

  private _acceptBootstrapHistory(
    clientSession: AcpLiveSession,
    history: Awaited<ReturnType<AcpLiveSession['getHistory']>> | null,
    session: ReturnType<AcpChatStore['_sessionRecord']>,
    generation: number,
  ): boolean {
    if (history && !history.success) throw resultError(history.error);
    // A spawned child has a durable first utterance. Once its ACP cell is ready and idle,
    // an empty history is a record-integrity failure, not a valid empty conversation. Surface it
    // instead of rendering a silent blank panel (the old Claude rendezvous bypass shape, #4949).
    const childSession = session?.spawnedBySessionId;
    const stateAfterLoad = clientSession.sessionState.current();
    const turnCount = history ? history.data.turns.length : this._history!.state.turns.length;
    if (
      childSession
      && session?.firstUtterance
      && turnCount === 0
      && stateAfterLoad.lifecycle === 'ready'
      && !stateAfterLoad.isGenerating
      && stateAfterLoad.queuedPrompts.length === 0
    ) {
      throw new Error('Spawned session is ready but its ACP transcript is empty; reload the session to recover provider history.');
    }
    // `reattachAfterHostReload()` 不看「上一次开场跑完没有」就重跑一次开场(#5550 那条路本来
    // 就该重挂)⇒ 慢的那次会在快的那次**之后**回到这里。没有这道代次闸的话,它会把自己那份
    // 陈的 history + 陈的 session handle 提交进 `this.session`,而界面上选中的是新的那条。
    if (this._disposed || generation !== this._historyGeneration) {
      clientSession.dispose();
      return false;
    }
    if (this._visualEvidenceOverride) {
      clientSession.dispose();
      return false;
    }
    if (history) this._takeRuntimePage(history.data);
    return true;
  }

  private _mountBootstrapSession(clientSession: AcpLiveSession): void {
    runInAction(() => {
      this.session?.dispose();
      this.session = clientSession;
      // A page draws from its timeline whatever the session (`_seedFromTimeline`); a side chat draws its runtime's page,
      // its running turn from the session (`connectSession`).
      if (this._history) this._seedFromTimeline();
      else this.chatState.transcript.history.seed(this._composedHistory());
      this._subscribeLiveSession(clientSession);
      this._resumeDraftSync(clientSession);
      this._applyDraftSnapshot(clientSession.draft.current());
      this.historyLoading = false;
      this.loadError = null;
      this._syncMessageCount();
    });
  }

  private _acceptBootstrapFailure(generation: number, bootstrapSession: AcpLiveSession | undefined): boolean {
    if (this._disposed || generation !== this._historyGeneration) {
      if (generation !== this._historyGeneration) bootstrapSession?.dispose();
      return false;
    }
    if (this._visualEvidenceOverride) {
      bootstrapSession?.dispose();
      return false;
    }
    return true;
  }

  private _resumeAfterBootstrapLink(
    back: boolean,
    generation: number,
    bootstrapSession: AcpLiveSession | undefined,
    machine: string | null,
    options: BootstrapOptions | undefined,
  ): boolean {
    if (this._disposed || generation !== this._historyGeneration) {
      bootstrapSession?.dispose();
      return true;
    }
    if (!back) return false;
    log.info('ACP chat machine link came back within the grace; starting the session again', { sessionId: this.sessionId, machine });
    bootstrapSession?.dispose();
    void this._runBootstrap(options);
    return true;
  }

  private _recordBootstrapFailure(error: unknown, loadError: AcpLoadError, machine: string | null, providerId: string | undefined): void {
    const details = {
      sessionId: this.sessionId,
      projectId: this.projectId,
      error,
    };
    if (loadError.kind === 'provider_session_missing') {
      log.info('ACP provider session is missing', details);
    } else if (loadError.kind === 'connection_lost') {
      log.warn('ACP chat bootstrap lost the machine link; starting again once it reconnects', { ...details, machine });
    } else {
      log.error('ACP chat bootstrap failed', details);
    }
    runInAction(() => {
      this.historyLoading = false;
      this.loadError = loadError;
      this._syncMessageCount();
    });
    this._refreshBootstrapAuth(providerId);
  }

  private _refreshBootstrapAuth(providerId: string | undefined): void {
    if (this.loadError?.kind === 'auth_required' && providerId) void this._refreshAuthStatus(providerId);
  }

  private async _runBootstrapInner(options?: BootstrapOptions): Promise<void> {
    let providerId: string | undefined;
    let bootstrapSession: AcpLiveSession | undefined;
    const { attachOnly, retry } = options ?? {};
    const { openingAtStart, resuming, keepHistory, generation, attachmentAbort } = this._beginBootstrap(attachOnly);
    try {
      const storedHistoryReady = this._readBootstrapHistory(generation, keepHistory);
      const session = this._sessionRecord();
      // Opening a session whose engine record is gone only shows why; the person's retry (reconnect to the original
      // engine session) goes on to session-life, which loads the recorded id again and fails the same way if it is
      // still gone. New input can also start it (session-life checks whether the record is back): the page then attaches
      // when the life view goes ready, like after a person's stop, and the stored mark is never read over a live run.
      if (session?.providerSessionState === 'missing' && retry !== true
        && sessionLifeView(this.runtimeSessionId)?.kind !== 'ready') {
        // provider 那侧的会话引用永久失效了。会话**照常打开**,时间线照常上屏 ——
        // 失效的是「接着聊」这件事,不是「看看我说过什么」。
        //
        // ⚠️ 这个判断此前写在上面那次读历史**之前**并且直接 return,于是记录完好无损却一行都画不出来,
        // 用户永久看不到自己说过的话。
        // 而 `providerSessionState: 'missing'` 是**写进库的持久状态**,判据只是一个
        // `-32002` 错误码(`packages/session-core/src/acp/provider-session.ts`)——
        // 一次误判就是永久。⇒ 读历史无条件先行,❌ 这一步之前不许有任何 return。
        // (spec `session-always-openable`)
        await storedHistoryReady;
        runInAction(() => {
          this.historyLoading = false;
          this.loadError = { kind: 'provider_session_missing', message: '' };
          this._attachWhenReady = true;
        });
        return;
      }
      // Every session, side chat included, is started by its host's session-life; the page only attaches once the
      // host says it is ready (one start owner).
      providerId = session?.providerId;
      // Not ready = failed: the page says why from the view (`loadError`).
      if (!attachOnly && !await this._startThroughLife(retry === true)) {
        this._refreshBootstrapAuth(providerId);
        return;
      }
      // 起引擎与读历史**并行**:两件事互不依赖。❌ 不许把 spawn 排在一次读之后 ——
      // 本机读起来接近零延迟,会把这个串行藏得看不见,换到读得慢的那一侧(记录大、盘忙、
      // 别的机器上的会话)它就是白等的一段,而 spec 要求会话启动不被任何东西挡住。
      const clientSessionReady = attachAcpSessionWhenReady(this.runtimeSessionId, attachmentAbort.signal, { transcript: this._history === null });
      // 引擎这一路的错误统一在下面 await 时抛;这里只是别让它在等历史期间变成未处理拒绝。
      clientSessionReady.catch(() => {});

      // 等它只为下面那条「派出的子会话不该是空的」判据,上屏在上面就做过了。A record its agent has not written yet
      // does not hold this: the host answers the first read with an empty page and pushes the record when it is written.
      await storedHistoryReady;
      const clientSession = await clientSessionReady;
      bootstrapSession = clientSession;

      if (resuming) {
        const delta = await this._mergeRuntimeChanges(clientSession, generation);
        const outcome = this._acceptBootstrapResume(clientSession, generation, delta);
        if (outcome === 'stale') return;
        if (outcome === 'reset') return this._runBootstrapInner(options);
      } else {
        const history = this._history ? null : await clientSession.getHistory(undefined, 100);
        if (!this._acceptBootstrapHistory(clientSession, history, session, generation)) return;
      }
      this._mountBootstrapSession(clientSession);
    } catch (error) {
      if (!this._acceptBootstrapFailure(generation, bootstrapSession)) return;
      const machine = machineRegistry.machineOf(this.runtimeSessionId);
      const loadError = this._loadErrorOf(error, openingAtStart);
      // 线断了:先在宽限里等它回来,回来了就悄悄再开一次(换线 / 几秒的抖动 ❌ 出那一行);等满了才说。
      if (loadError.kind === 'connection_lost') {
        const back = await this._awaitMachineLink(loadError.deviceId, openingAtStart);
        if (this._resumeAfterBootstrapLink(back, generation, bootstrapSession, machine, options)) return;
      }
      this._recordBootstrapFailure(error, loadError, machine, providerId);
    }
  }

  private async _refreshAuthStatus(providerId: string): Promise<void> {
    try {
      const client = await getAgentConfigRuntimeClient(machineRegistry.machineOf(this.runtimeSessionId));
      const result = await client.refreshAuthStatus({ providerId });
      if (!result.success) {
        log.warn('Failed to refresh agent auth status after ACP auth error', {
          providerId,
          error: result.error,
        });
      }
    } catch (error) {
      log.warn('Failed to refresh agent auth status after ACP auth error', {
        providerId,
        error,
      });
    }
  }

  /**
   * Ask the host's session-life to start this session and wait for its projection to settle. A side chat first
   * opens its fork entry (idempotent), then starts like any session.
   * `retry`: the person asked to start it again; opening a failed session only shows why it failed (contract (e)).
   * Resolves whether the view became ready; a failed one is said by `loadError`.
   */
  private async _startThroughLife(retry: boolean): Promise<boolean> {
    const id = this.runtimeSessionId;
    if (this.runtimeView) {
      this._forkOpened = forkSessionLife({ forkId: id, parentId: this.sessionId, forkFromProviderSessionId: this.runtimeView.forkFromProviderSessionId });
      await this._forkOpened;
    }
    // Only a view published after this start answers it: an older failed view is the previous attempt's.
    const before = await readSessionLife(id);
    if (before.kind === 'ready') return true;
    if (before.kind === 'failed' && !retry) return false;
    if (retry) runInAction(() => { this._lifeRetriedVersion = before.version; });
    // A person's stop holds across a reopen: opening never undoes it, and the page is simply open. Sending (or sending a
    // held message now) starts it, and the view going ready attaches this page then (`_drawLifeHead`).
    if (!retry && before.hold === 'user-stop') {
      runInAction(() => {
        this._attachWhenReady = true;
        this.historyLoading = false;
      });
      return false;
    }
    await startSessionLife(id);
    await when(() => {
      const view = sessionLifeView(id)!;
      return view.version > before.version && (view.kind === 'ready' || view.kind === 'failed');
    });
    return sessionLifeView(id)!.kind === 'ready';
  }

  private async _exportTranscript(kind: 'parsed' | 'raw'): Promise<void> {
    const session = this.session;
    if (!session) {
      this._toastError('acpFailure.exportTranscript', new Error('Chat is not loaded.'));
      return;
    }

    try {
      const result =
        kind === 'raw' ? await session.exportRawAcpLog() : await session.exportTranscript();
      if (!result.success) {
        this._toastError('acpFailure.exportTranscript', result.error);
        return;
      }

      const label = kind === 'raw' ? 'raw ACP log' : 'parsed transcript';
      const suffix = kind === 'raw' ? 'acp-raw' : 'transcript';
      const saved = await rpc.app.saveTextFile({
        title: `Export ${label}`,
        defaultPath: `${this.sessionId}-${suffix}.json`,
        content: result.data,
      });
      if (!saved.success) {
        this._toastError('acpFailure.exportTranscript', new Error(saved.error));
        return;
      }
      if (!saved.path) return;
      toast({ title: `Exported ${label}` });
    } catch (error) {
      this._toastError('acpFailure.exportTranscript', error);
    }
  }

  private _clearConfirmedModelSettingError(session: AcpLiveSession): void {
    if (!this._modelSettingRecovery || this.session !== session
      || HOST_NOT_SETTLED.has(session.sessionState.current().lifecycle)
      || !session.config.current().modelOptions?.selected) return;
    runInAction(() => {
      this.modelSettingError = null;
      this._modelSettingRecovery = false;
    });
  }

  private _subscribeSubagentCards(session: AcpLiveSession): void {
    let refreshingChildren = false;
    let childrenChanged = false;
    let unsubscribed = false;
    const refreshChildHistory = async (): Promise<void> => {
      childrenChanged = true;
      if (refreshingChildren) return;
      refreshingChildren = true;
      try {
        while (childrenChanged && !unsubscribed) { childrenChanged = false; await this._refreshHistory({ preserveLiveTurn: true }); }
      } finally { refreshingChildren = false; }
    };
    // A subagent's calls and its running text stay in the registry (#2500). The turn that launched it is revised
    // only when what its card shows changes, so that is the only time a side chat reads its history again (the
    // timeline revises it on its own).
    const cardFacts = (agents: readonly AgentState[]): string => agents
      .filter((agent) => agent.subagentSessionId && agent.launchTurnId !== this.runningTurn?.id)
      .map((agent) => [agent.agentId, agent.status, agent.startedAt, agent.canCancel === true, agent.model ?? ''].join('\u0001')).join('\u0002');
    let shownCardFacts = cardFacts(session.agents.current());
    this._unsubs.push(() => { unsubscribed = true; }, session.agents.onChange((agents) => {
      runInAction(() => this._syncLiveSubagentIds(agents));
      const facts = cardFacts(agents);
      if (facts === shownCardFacts) return;
      shownCardFacts = facts;
      if (!this._history) void refreshChildHistory();
    }));
  }

  private _onLiveSessionStateChange(session: AcpLiveSession): void {
    const next = session.sessionState.current();
    this._clearConfirmedModelSettingError(session);
    const startedNewTurn =
      next.activeTurnId !== null && next.activeTurnId !== this._lastActiveTurnId;
    const removedManual = this._lastQueuedPrompts.find(
      (prompt) =>
        prompt.origin === 'manual'
        && !prompt.clientMessageId
        && !next.queuedPrompts.some((current) => current.id === prompt.id)
    );
    const active = this.runningTurn;
    if (
      startedNewTurn
      && removedManual
      && !containsUserPrompt(active, removedManual)
    ) {
      // The queue and active turn are separate live models. Keep the stable queue id visible
      // for the few frames between their updates; the authoritative active turn replaces it.
      this.chatState.transcript.activeTurn.set(queuedPromptTurn(removedManual));
    }
    const runningMoved = next.activeTurnId !== this._lastActiveTurnId;
    this._lastQueuedPrompts = [...next.queuedPrompts];
    this._lastActiveTurnId = next.activeTurnId;
    // @@@legacy-shim - a host before the timeline's runtime reading names the running turn here (`_legacyRunningTurnId`).
    if (runningMoved && this._history && !this._history.state.runtime) this._seedFromTimeline();
    this._syncRuntimeBackgroundTaskIds(next);
    if (next.lifecycle === 'lost' && this.session === session) {
      this._onSessionLost(next);
      this._onSessionClosedByHost(session, this.loadError);
    }
    if (next.lifecycle === 'closed') this._onSessionClosedByHost(session);
    this._syncMessageCount();
  }

  private _subscribeLiveSession(session: AcpLiveSession): void {
    this._unsubs.splice(0).forEach((unsub) => unsub());
    // 挂上了:停着时盯会话表的那一格交还 —— 之后它停没停由这条会话自己的状态说(`_onSessionClosedByHost`)。
    this._setParkWatch(null);
    const initialState = session.sessionState.current();
    this._clearConfirmedModelSettingError(session);
    this._unsubs.push(session.config.onChange(() => this._clearConfirmedModelSettingError(session)));
    this._subscribeSubagentCards(session);
    this._lastQueuedPrompts = [...initialState.queuedPrompts];
    this._lastActiveTurnId = initialState.activeTurnId;
    runInAction(() => {
      this._syncRuntimeBackgroundTaskIds(initialState);
      this._syncLiveSubagentIds(session.agents.current());
    });
    // The page draws the transcript from the timeline alone (`_seedFromTimeline`): the running turn and its terminals
    // included. Only a side chat, which has no timeline, draws its runtime's running turn.
    const sideChat = this._history === null;
    const disconnectChatSession = connectSession(
      this.chatState,
      {
        ...(sideChat ? { activeTurn: asValueSource(session.activeTurn) } : {}),
        plan: asValueSource(session.plan),
        sessionState: asValueSource(session.sessionState),
      },
      {
        onTurnCommitted: () => {
          // 旁听口(别的机器上的会话里发现端口,见 session-output-observers.ts):刚提交的就是此刻保留的那一帧。
          notifyCommittedTurn(
            { projectId: this.projectId, sessionId: this.sessionId },
            this.chatState.transcript.state.activeTurnSnapshot
          );
          void this._refreshHistory();
        },
      }
    );
    this._unsubs.push(
      disconnectChatSession,
      ...(sideChat ? [this._bindTerminalOutputs(session), session.activeTurn.onChange(() => runInAction(() => this._syncMessageCount()))] : []),
      session.sessionState.onChange(() => runInAction(() => this._onLiveSessionStateChange(session))),
      // #7327 运行时进程重启过(本机 worker 被拉起、server 升级重起账号进程):新进程里没有这条会话,
      // 旧进程也没来得及发 `closed`。重连时这份状态被拒(NOT_FOUND)就是那句话 —— 与宿主停掉是同一个状态。
      // 少了这一行,句柄指着不存在的会话:打一个字被拒一次「草稿没存上」,发出去的那句停在「处理中」。
      session.sessionState.onGone(() =>
        runInAction(() => {
          if (this.session !== session) return;
          this._onSessionClosedByHost(session);
          // The old host cannot commit its final frame. Read recovery exactly as reopening a stopped session.
          batch(() => {
            this.chatState.transcript.activeTurn.set(null);
            this.chatState.session.setGenerating(false);
          });
          this._reloadReleasedTranscript();
        })
      ),
      session.sessionState.onChange(() =>
        runInAction(() => {
          this._syncMessageCount();
        })
      ),
      session.draft.onChange((draft, meta) =>
        runInAction(() => {
          this._applyDraftSnapshot(draft, meta.kind);
        })
      ),
      session.onDraftSyncReady(() => runInAction(() => this._resumeDraftSync(session)))
    );
  }

  private _scheduleDraftWrite(text: string, rev: number): void {
    if (this._draftTimer !== null) window.clearTimeout(this._draftTimer);
    this._draftTimer = window.setTimeout(() => {
      this._draftTimer = null;
      const draft = { rev, input: text.trim().length > 0 ? { text } : null };
      // Until the page attaches the draft is local to this store; there is no session to persist it through.
      const session = this.session;
      if (!session?.canSyncDraft()) return;
      const generation = session.draftConnectionGeneration;
      void session
        .setPromptDraft(draft)
        .then((result) => {
          if (this._disposed || this.session !== session || generation !== session.draftConnectionGeneration) return;
          if (!result.success) this._toastError('acpFailure.syncDraft', result.error);
          if (result.success && draft.input === null && this._pendingDraftRev === rev) {
            runInAction(() => {
              this._pendingDraftRev = null;
            });
          }
        })
        .catch((error: unknown) => {
          if (!this._disposed && this.session === session && generation === session.draftConnectionGeneration) this._toastError('acpFailure.syncDraft', error);
        });
    }, 300);
  }

  private _resumeDraftSync(session: AcpLiveSession): void {
    if (this.session !== session || !session.canSyncDraft() || this._pendingDraftRev === null) return;
    // The local edit (including an empty draft after sending) wins over the new runtime's snapshot.
    this._draftRev = Math.max(this._draftRev, session.draft.current()?.rev ?? 0) + 1;
    this._pendingDraftRev = this._draftRev;
    this._scheduleDraftWrite(this.draftText, this._draftRev);
  }

  private _applyDraftSnapshot(draft: PromptDraft | null | undefined, kind: 'seed' | 'update' = 'seed'): void {
    if (draft === undefined || (draft && kind === 'seed' && this.isSettledSeed?.(draft.text))) return;
    if (this._pendingDraftRev !== null && this.session && !this.session.canSyncDraft()) return;
    if (draft === null) {
      // A new host starts empty. Only a live clear, not its initial snapshot, can discard the local text.
      if (kind === 'update' && this._pendingDraftRev === null) {
        this._draftRev += 1;
        this.draftText = '';
      }
      return;
    }

    if (this._pendingDraftRev !== null) {
      if (draft.rev >= this._pendingDraftRev) {
        this._draftRev = Math.max(this._draftRev, draft.rev);
        this._pendingDraftRev = null;
      }
      return;
    }

    if (draft.rev >= this._draftRev) {
      this._draftRev = draft.rev;
      this.draftText = draft.text;
    }
  }

  /**
   * Where the reader left the transcript is in the session's workspace node (`reading`): read before the history opens,
   * so `_openHistory` brings them back to that row after a restart, and written as it changes. The release reset
   * (`_transcriptReleased`) is not a reader's position and is not written.
   */
  private _keepReadingPosition(sessionId: string): void {
    const node: ['sessions', string] = ['sessions', sessionId];
    const saved = readWorkspace<ScrollMode>(node, 'reading');
    if (saved) this.chatState.scroll.set(saved);
    const scroll = this.chatState.scroll;
    const set = scroll.set;
    let pending: ReturnType<typeof setTimeout> | null = null;
    scroll.set = (mode) => {
      set(mode);
      if (this._transcriptReleased || pending) return;
      pending = setTimeout(() => {
        pending = null;
        if (!this._disposed) writeWorkspace(node, 'reading', scroll.get().kind === 'tail' ? undefined : scroll.get());
      }, 250);
    };
  }

  private _bindTerminalOutputs(session: AcpLiveSession): () => void {
    return bindSessionTerminalOutputs(session, terminals => this.chatState.session.setTerminals(terminals));
  }

  /**
   * Reads the timeline and draws it. A reader who had scrolled up (`chatState.scroll` holds their row) comes back to
   * that row when it is in the bounded opening window. A missing or more distant anchor opens at the tail.
   */
  private async _openHistory(generation: number): Promise<void> {
    const history = this._history!;
    this._historyDrawn = false;
    await history.open();
    const mode = this.chatState.scroll.get();
    if (mode.kind === 'anchor') {
      const holds = (turns: readonly TranscriptTurn[]) => turns.some(turn => turn.items.some(item => mode.itemId === item.id || mode.itemId.startsWith(`${item.id}:`)));
      const current = () => !this._disposed && generation === this._historyGeneration && this.chatState.scroll.get() === mode;
      let found = holds(history.state.turns);
      for (let pages = 0; !found && pages < 3 && current() && history.hasOlder; pages++) {
        const page = await history.older();
        found = holds(page);
        if (!page.length) break;
      }
      if (!found && current() && !holds(history.state.turns)) this.chatState.scroll.set({ kind: 'tail' });
    }
    if (this._disposed || generation !== this._historyGeneration) return;
    this._historyDrawn = true;
    this._seedFromTimeline();
    // An empty timeline keeps 「加载中」 while a start is on its way: the first turn comes from it.
    if (history.state.turns.length > 0) runInAction(() => { this.historyLoading = false; });
  }

  /**
   * Draws the timeline: its finished turns, and the turn its runtime names as running (`splitActiveTurn`). The timeline
   * already shows a runtime's turn in place of the record's copy, and keeps a finished one until its record holds it
   * (`runtime-turn.ts`), so what it holds is drawn as it is: one channel, one copy of each turn.
   */
  private _seedFromTimeline(): void {
    if (!this._history || !this._historyDrawn || this._transcriptReleased || this._visualEvidenceOverride) return;
    runInAction(() => batch(() => {
      this.chatState.session.setNativePublicationFailures(this._history!.state.nativePublicationFailures ?? []);
      const transcript = this.chatState.transcript;
      const view = this._historyView();
      const ended = this._timelineRunningTurn;
      // Seed only when a finished turn changed: a seed clears the running turn, and the next set would draw every row of it
      // anew. Left in place, it is patched row by row.
      const drawnHistory = transcript.history.get();
      if (view.turns.length !== drawnHistory.length || view.turns.some((turn, at) => turn !== drawnHistory[at])) transcript.history.seed(view.turns);
      transcript.activeTurn.set(view.activeTurn);
      this._timelineRunningTurn = view.activeTurn;
      if (ended && ended.id !== view.activeTurn?.id) {
        // 旁听口(见 session-output-observers.ts):一轮跑完,以时间线里它此刻的样子报出去。
        notifyCommittedTurn({ projectId: this.projectId, sessionId: this.sessionId }, view.turns.find(turn => turn.id === ended.id) ?? ended);
      }
      const terminals = this._history!.state.terminals;
      if (terminals !== this._drawnTerminals) {
        this._drawnTerminals = terminals;
        this.chatState.session.setTerminals(terminals.map(terminalPresentation));
      }
      const pending = this.chatState.session.state.pendingPrompt;
      const drawn = view.activeTurn ? [...view.turns, view.activeTurn] : view.turns;
      if (pending && ((!pending.delivery && view.activeTurn !== null) || inputTakenOver(pending.id, drawn))) {
        this.chatState.session.setPendingPrompt(null);
      }
      this._syncMessageCount();
    }));
  }

  private _composedHistory(): TranscriptTurn[] {
    return this._historyView().turns;
  }

  /**
   * The finished turns and the running one as drawn. Durable host messages (owner notifications) join the running
   * turn that made the call (`projectOwnerNotifications`); a recorded turn keeps them beside it, ordered by time.
   */
  private _historyView(): { turns: TranscriptTurn[]; activeTurn: TranscriptTurn | null } {
    if (!this._history) {
      // 分叉重放进来的来源历史是给模型的上下文,不画;挂上之前就从这个视图开出来的那一轮照画(#6762)。
      return { turns: sideChatOwnTurns([...this._olderHistoryTurns, ...this._runtimeTurns]), activeTurn: this.session?.activeTurn.current() ?? null };
    }
    const { turns, runtime } = this._history.state;
    const { settled, active } = splitActiveTurn(turns, runtime ? runtime.activeTurnId : this._legacyRunningTurnId());
    return projectOwnerNotifications([...settled], active);
  }

  /**
   * @@@legacy-shim - a host before `TimelineRuntime` says which turn runs only in the session state the page holds
   * (`activeTurnId`, the runtime's running turn: `cell.ts` `sessionState`); with no session attached, nothing runs. ❌ guess
   * from an open last turn here: a record without turn ends keeps one open on an idle session. Remove once no host
   * before the timeline's runtime reading is left (heartbeats below 5%).
   */
  private _legacyRunningTurnId(): string | null {
    return this.session?.sessionState.current().activeTurnId ?? null;
  }

  /** 还能不能往上翻。到头或还没读到第一页时都是 false。 */
  get canLoadOlderHistory(): boolean {
    return this._history ? this._history.hasOlder : typeof this._olderCursor === 'number';
  }

  /** The timeline draws the pages it reads (`_seedFromTimeline`): the list is not handed them. */
  get historyManagedByHost(): boolean {
    return this._history !== null;
  }

  /** Changes each time this store starts its history over; a reader holding pages across awaits compares it. */
  get historyEpoch(): number {
    return this._historyGeneration;
  }

  // History window: the bodies live in acp-chat-store-history.ts; these delegates keep `this` and every caller.
  /** One older page (#5381), oldest first; at the top or on a failed read, quietly nothing. */
  loadOlderHistory(until?: string): Promise<TranscriptTurn[]> { return historyWindow.loadOlderHistory(this, until); }
  /** The list drew a page it was handed (`historyManagedByHost` false): the finished turns changed, and their readers hear it. */
  olderTurnsShown(): void { runInAction(() => this._syncMessageCount()); }

  private _resyncHistoryInPlace(session: AcpLiveSession): Promise<'applied' | 'unsupported' | 'stale'> { return historyWindow.resyncHistoryInPlace(this, session); }

  private _mergeRuntimeChanges(
    session: AcpLiveSession,
    generation: number,
  ): Promise<{ error: unknown } | { reset: true; sameRun: boolean } | null> { return historyWindow.mergeRuntimeChanges(this, session, generation); }

  /**
   * 会话刚刚死了(适配器非正常退出)。
   *
   * ⚠️ **必须在这里重读一次历史,否则最后一轮的说辞会停在半路上**(#5858)。
   *
   * 时序(真机实测,mac1 2026-09-20,回合中途 kill -9):连接塌掉先让在飞的 `session/prompt`
   * 抛「ACP connection closed」⇒ 运行时把那一轮落成 `prompt_failed` ⇒ 这一侧照常重读一次
   * (`onTurnCommitted`)⇒ **毫秒之后**运行时才收到进程的 exit,据此把**同一轮**改口成
   * `process_closed` + 退出码/信号/stderr 尾巴。
   *
   * 而把新历史送过来的那条路(运行时的 `emitCommittedTurns`)**只发新增的那几轮** ——
   * 改口不改变轮数,于是它一条都不发,这一侧就永远停在改口之前那句「这条指令没能送达」上
   * (而指令其实送达了,是引擎死了)。运行时那边是对的,缺的只是这一侧再问一次。
   *
   * ⇒ 「会话刚死」是一个**明确的事件**,不是轮询:它恰好就是最后一轮可能被改口的那一刻。
   * ❌ 不用定时器、❌ 不做无条件轮询。判据见 `acp-chat-store.superseded-outcome.test.ts`
   * (把下面那次 `_refreshHistory` 删掉,它会红)。
   */
  /**
   * #6497 宿主把这条会话**故意**停掉了:归档、切到编程模式、父会话 `session_stop`、远程 / 扩展停止。
   * 运行时在 dispose 这条会话的 live 实例之前,最后发出的 state 是 `closed`(与 `lost` 不同:那是
   * 适配器意外退出,要给「重连」;这里没有故障可报)。运行时进程整个重启过时没有人发 `closed`,
   * 由状态副本的 `onGone` 走到这里(#7327)—— 新进程里同样没有这条会话,同样等下一句再起。
   *
   * 这条会话此刻在运行时里不存在 —— 拿它当活会话,下一句发出去就是「Failed to send message」、回合停在 Working
   * (mac1 实测:session_stop 之后离开 8 s 再回来照样发不出)。⇒ 退订、`session` 置空,屏上的记录原样留着。
   *
   * ❌ 不在这里把会话重新起起来:停是宿主的本意 —— 归档了、切到编程腿了、被父会话停了,
   * 聊天面自己把它拉起来就是在违背那个决定(切到编程腿时还会和伪终端那条腿同时活着)。
   * 起它的是宿主:用户的下一句(经 custody),或者定时、投递、重开:句柄的副本跟着会话 id 走
   * (session-wire @@@follow-key),宿主把它再拉起来时重新 seed,这一侧随即重挂,❌ 等人发一句(10-19 实撞)。
   */
  private _onSessionClosedByHost(closed: AcpLiveSession, loadError: AcpLoadError | null = null): void {
    if (this.session !== closed) return;
    this._unsubs.splice(0).forEach((unsub) => unsub());
    this.session = null;
    // What the closed turn came to is in the record: the timeline goes on and draws it, as for a stopped session.
    this._seedFromTimeline();
    this._unsubs.push(
      // 等它起完(重放过往回合)再挂:挂在 starting / replaying 上,读到的引擎历史缺一截,补上来的回合会再画一遍。
      closed.sessionState.onChange((state) => {
        if (HOST_NOT_SETTLED.has(state.lifecycle) || this._bootstrapsInFlight > 0) return;
        runInAction(() => this.reattachAfterHostReload());
      }),
      () => closed.dispose()
    );
    this._closedByHost = true;
    this._loadStoredQueue((error) => this._toastError('acpFailure.refreshHistory', error));
    this.historyLoading = false;
    this.loadError = loadError;
  }

  /** 停着时运行时替它存着的那份队列(只读、锁着显示);下一次起时运行时先发它们。只读存档,❌ 叫醒它。 */
  private _loadStoredQueue(onError: (error: unknown) => void): void {
    const generation = ++this._storedQueueGeneration;
    void getAcpRuntimeClient(machineRegistry.machineOf(this.runtimeSessionId))
      .then((client) => client.getStoredQueue({ sessionId: this.runtimeSessionId }))
      .then((queue) => {
        if (this._disposed || !this._closedByHost || generation !== this._storedQueueGeneration) return;
        runInAction(() => { this._storedQueue = queue; });
      })
      .catch(onError);
  }

  private _onSessionLost(next: { failure?: { message?: string } | null }): void {
    this.historyLoading = false;
    this.loadError = {
      kind: 'adapter_lost',
      message: next.failure?.message ?? 'ACP adapter exited unexpectedly; reconnect to continue.',
    };
    void this._refreshHistory();
  }

  private _applyHistoryReset(resynced: Awaited<ReturnType<AcpChatStore['_resyncHistoryInPlace']>>): boolean {
    if (resynced === 'applied') return true;
    if (resynced === 'unsupported') {
      this._runtimeCursor = null;
      this.reattachAfterHostReload();
    }
    return false;
  }

  private _historyMergeOutcome(failed: { error: unknown } | null): { merged: boolean; linkLost: unknown } {
    if (!failed) return { merged: true, linkLost: null };
    if (isConnectionLostError(failed.error)) return { merged: false, linkLost: failed.error };
    this._toastError('acpFailure.refreshHistory', failed.error);
    return { merged: false, linkLost: null };
  }

  private _historyRefreshFailure(error: unknown): unknown {
    if (isConnectionLostError(error)) return error;
    // 对账本身失败也要把帧交还，否则它会一直压在最新内容上面；❌ 静默吞掉这次失败。
    log.warn('Failed to reconcile transcript after a committed turn', {
      error: error instanceof Error ? error.message : String(error),
    });
    this._toastError('acpFailure.refreshHistory', error);
    return null;
  }

  private _waitForHistoryLink(
    session: AcpLiveSession,
    refreshGeneration: number,
    linkLost: unknown,
    options: HistoryRefreshOptions | undefined,
  ): void {
    // @@@reconcile-across-link-loss - 对账的那一问随断线没了:宿主那边这一轮好好的,只是这边还没读到。
    // 刚讲完的那一帧原样留着(❌ 交还 —— 交还 = 整条从屏上消失,已提交列表里又还没有它),线回来再对一次账。
    // 等的是这条会话自己那条线(同 session-attachment),❌ 定时器重试。
    log.warn('Transcript reconciliation waits for the connection', {
      sessionId: this.sessionId,
      error: linkLost instanceof Error ? linkLost.message : String(linkLost),
    });
    runInAction(() => { this.reconcileAwaitingLink = true; });
    const wait = new AbortController();
    this._unsubs.push(() => {
      wait.abort();
      runInAction(() => { this.reconcileAwaitingLink = false; });
    });
    void session.whenConnected(wait.signal).then(() => {
      if (this._disposed || this.session !== session || refreshGeneration !== this._historyGeneration) return;
      runInAction(() => { this.reconcileAwaitingLink = false; });
      void this._refreshHistory(options);
    }, () => undefined);
  }

  private _publishRefreshedHistory(
    retainedFrameId: string | null,
    retainedPending: AcpChatStore['chatState']['session']['state']['pendingPrompt'],
    session: AcpLiveSession | null,
    options: HistoryRefreshOptions | undefined,
  ): void {
    const currentFrame = this.chatState.transcript.state.activeTurnSnapshot;
    const newerFrame = (currentFrame?.id ?? null) !== retainedFrameId;
    const liveFrame = options?.preserveLiveTurn ? session?.activeTurn.current() : null;
    this.chatState.transcript.history.seed(this._composedHistory());
    // history.seed resets activeTurn by contract. If another turn started while this history
    // request was in flight, put that newer frame back instead of erasing it until commit.
    if (newerFrame && currentFrame) {
      this.chatState.transcript.activeTurn.set(currentFrame);
    } else if (liveFrame) {
      // Child progress revises committed history while a notification or another turn is still live.
      this.chatState.transcript.activeTurn.set(liveFrame);
    }
    // Do not clear a prompt that was admitted after this reconciliation started.
    if (this.chatState.session.state.pendingPrompt === retainedPending
      && (!retainedPending?.delivery || inputTakenOver(retainedPending.id, this._composedHistory()))) {
      this.chatState.session.setPendingPrompt(null);
    }
  }

  private _finishHistoryRefresh(
    merged: boolean,
    retainedFrameId: string | null,
    retainedPending: AcpChatStore['chatState']['session']['state']['pendingPrompt'],
    session: AcpLiveSession | null,
    options: HistoryRefreshOptions | undefined,
  ): void {
    // seed 先把活动轮清掉、下面再放回去:两步必须是转录的同一次更新(Solid `batch`)。分成两次的话,
    // 活动轮的每一行都会被卸掉重挂 —— 正在流式的那几段话淡入从头再放一遍,整段一闪(owner 10-27 录像:
    // 前一轮派出的后台 agent 每报一次进度,这一轮已经写出的话就闪一下)。
    runInAction(() => batch(() => {
      if (merged) {
        this._publishRefreshedHistory(retainedFrameId, retainedPending, session, options);
      }
      // 这一百毫秒里用户可能已经开了新一轮 —— 那一轮此刻占着 activeTurn，别把它抹掉。
      if (
        (this.chatState.transcript.state.activeTurnSnapshot?.id ?? null) === retainedFrameId
        && (!options?.preserveLiveTurn || session?.activeTurn.current()?.id !== retainedFrameId)
      ) {
        this.chatState.transcript.activeTurn.set(null);
      }
      this._syncMessageCount();
    }));
  }

  /**
   * 侧边聊天一轮讲完后跟它的引擎对一次账。对账期间**画面上保留着刚讲完的那一帧**（见 chat-state.syncActiveTurn）：
   * 已提交列表只由这里的 seed 填充，若提交时就把活的那一轮抹掉，这一次往返（实测 ~100ms）里
   * transcript 会整段空掉、输入框退回空会话占位再弹回来 —— 也就是「答完了反而闪一下」。
   * 拿到结果（成功或失败）都要把那一帧交还，否则它会一直压在最新内容上面。
   * 只取改动游标之后的那几轮(`_mergeRuntimeChanges`)。
   */
  private async _refreshHistory(options?: HistoryRefreshOptions): Promise<void> {
    if (this.reverting) return;
    // The timeline pushes what was recorded: draw what it holds now, and the rest as it comes (`_seedFromTimeline`).
    if (this._history) {
      this._seedFromTimeline();
      return;
    }
    let refreshGeneration = this._historyGeneration;
    // 转录放掉了(`releaseTranscript`):不对账 —— 上屏时整份重读,这里读回来只会把它又攒起来。
    if (this._transcriptReleased) return;
    // 保留的那一帧就是此刻 activeTurn 上的这个对象：提交后 source.activeTurn 已是 null，
    // 不会再有人往它上面写，所以它的身份在这次往返里是稳的 —— 用身份判「还是我保留的那一帧吗」。
    const retainedFrame = this.chatState.transcript.state.activeTurnSnapshot;
    const retainedFrameId = retainedFrame?.id ?? null;
    const retainedPending = this.chatState.session.state.pendingPrompt;
    let merged = false;
    let linkLost: unknown = null;
    const session = this._requireSession('acpFailure.refreshHistory');
    if (session) {
      try {
        const failed = await this._mergeRuntimeChanges(session, refreshGeneration);
        if (failed && 'reset' in failed) {
          // Invalidate in-flight history pages, while retaining the live session and its replicas.
          if (failed.sameRun) refreshGeneration = ++this._historyGeneration;
          const resynced = failed.sameRun ? await this._resyncHistoryInPlace(session) : 'unsupported';
          merged = this._applyHistoryReset(resynced);
        } else {
          const outcome = this._historyMergeOutcome(failed);
          merged = outcome.merged;
          linkLost = outcome.linkLost;
        }
      } catch (error) {
        linkLost = this._historyRefreshFailure(error);
      }
    }
    if (refreshGeneration !== this._historyGeneration) return;
    if (linkLost && session) {
      this._waitForHistoryLink(session, refreshGeneration, linkLost, options);
      return;
    }
    this._finishHistoryRefresh(merged, retainedFrameId, retainedPending, session, options);
  }

  /** @internal Also called by `revertMessage` in acp-chat-store-edit.ts. */
  _syncMessageCount(): void {
    const state = this.chatState.transcript.state;
    const committedCount = state.committedTurns.reduce(
      (count, turn) => count + turn.items.length,
      0
    );
    const activeCount = state.activeTurnSnapshot?.items.length ?? 0;
    const pendingPromptCount = (this.chatState.session.state.pendingPrompt ? 1 : 0) + this.chatState.session.state.pendingMessages.length;
    this.messageCount = committedCount + activeCount + pendingPromptCount;
    this.transcriptRevision += 1;
  }

  /**
   * Every failed message action has the native row's identity, including a later retry from another view.
   * @internal Also called by `sendMessageEdit` in acp-chat-store-edit.ts.
   */
  async _messageAction(id: string, action: () => Promise<unknown>): Promise<boolean> {
    return runNativeInputAction(this.runtimeSessionId, id, machineRegistry.machineOf(this.runtimeSessionId), action,
      (error, attempt) => this._toastError('acpFailure.sendMessage', error, undefined, attempt));
  }

  /**
   * A setting that fails shows repair copy; a refused send says why, as on every other surface. Complete causes stay in the diagnostic log.
   * @internal Also called by the edit / revert group in acp-chat-store-edit.ts.
   */
  _toastError(title: AcpFailureTitle, error: unknown, displayReason?: string, attempt?: MessageFailureAttempt): void {
    const cause = describeFailureCause(error);
    const errorType = error && typeof error === 'object' && 'type' in error ? error.type : undefined;
    log.error('ACP chat action failed', { sessionId: this.sessionId, title, errorType, error: cause });
    const inputAction = title !== 'acpFailure.sendMessage' && title !== 'acpFailure.exportTranscript' && title !== 'acpFailure.refreshHistory' && title !== 'acpFailure.revert';
    const description = errorType === 'conversation_not_found'
      ? translateSessionMessage('acpFailure.sessionUnavailable')
      : serverDenial(error) ? messageForUser(error)
      : !inputAction || failureReason(displayReason ?? cause ?? '')
        ? failureText(displayReason ?? cause ?? '', translateSessionMessage)
        : translateSessionMessage('sessionError.settingFailedRetry');
    const notice = { title: translateSessionMessage(title), description, variant: 'destructive' as const };
    if (attempt) attempt.failed(notice);
    else toast({ ...notice, key: inputAction ? `session-action:${this.sessionId}:${title}` : undefined });
  }
}
