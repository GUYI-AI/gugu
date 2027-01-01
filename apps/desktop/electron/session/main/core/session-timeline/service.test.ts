import { beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { awaitFact } from '../../../../../../../tests/support/awaitFact';
import * as asks from '../asks';
import { postHarnessQuestion } from '../sessions/agent-question';
import { readQuestionAnswerDelivery } from '@gugu/session-core/session-record/question-answer';
import { forkStore, openRuntimeFork } from '../sessions/session-life-forks';
import { askInstallInSession } from '../apps/consent-in-session';
import { answerAppInstall } from '@renderer/features/apps/app-install-approval';
import { EXTENSION_API_VERSION_MIN_SUPPORTED } from '@shared/extensions/manifest';
import type { AppInstallAsk } from '@shared/extensions/host-actions';
import type { QueuedPrompt } from '@gugu/session-core/acp/client';
import { SessionInputAdmissionError } from '@gugu/core/shared/sessionInputAdmission';
import { SessionRecordNotFoundError } from '@gugu/session-core/session-record';
import type { SessionpageSessionsEvent, SessionpageSessionsListResult } from '@gugu/session-core/session-record/contract';
import { applySessionListEvent } from '@gugu/session-core/session-record/session-list-delta';
import type {
  PendingRequest,
  RecordCursor,
  SessionTimeline,
  Settlement,
  TimelineAfterResult,
  TimelineSnapshot,
} from '@gugu/session-core/session-record';
import { hostCatalog } from '../../../../../shared/host-localization';
import { setSessionHostCopy } from '../host-copy';

// The host injects its copy at startup; these cases read the Chinese host's.
setSessionHostCopy(hostCatalog('zh-CN').sessionHost);

type Row = {
  id: string;
  title: string;
  provider: string | null;
  providerSessionId: string | null;
  runtime: string | null;
  agentStatus: string | null;
  lastInteractedAt: string | null;
  projectId: string;
  /** 会话配置(第一句话记在这里);多数用例不关心。 */
  config?: unknown;
};

/** A cursor the host does not know: its first push to such a subscriber is the whole snapshot. */
const UNKNOWN = { epoch: 'unknown', seq: 0 };

const state = vi.hoisted(() => ({
  rows: [] as Array<{ session: Record<string, unknown>; project: Record<string, unknown> }>,
  /** 项目表里的本机项目(含还没有会话的)。 */
  projects: [] as Array<{ id: string; name: string; path: string }>,
  /** 这台机器上会话给自己排的定时(repo.listSessionSchedules 的桩);多数用例没有。 */
  schedules: [] as unknown[],
  deliverText: vi.fn(),
  forkEnqueue: vi.fn<typeof forkStore.enqueue>(),
  createModels: vi.fn<typeof import('./create-session').createModels>(),
  /** The session's v1 journal converted before its timeline folds it (`convert-journals.ts`); most sessions have none. */
  convert: vi.fn(async (_sessionId: string): Promise<string> => 'skipped'),
  nativeUnread: [] as string[],
  deliverPermission: vi.fn(),
  prepareQuestion: vi.fn(),
  deliverQuestion: vi.fn(),
  questionSend: vi.fn(),
  acceptedMessage: vi.fn(),
  /** 写侧「这条腿上有没有结算口」;null = 有。 */
  permissionChannelError: vi.fn(),
  /** 活运行时是否存在。null = 这台机器上没有 ACP 运行时进程（watch 返回 null）。 */
  pendingWatchAvailable: true,
  pendingWatchCalls: [] as string[],
  pendingWatchDisposed: 0,
  /** Held: the watch's first reading is not in until the test calls `readLive` (`watchSessionState`'s `onRead`). */
  liveReadHeld: false,
  readLive: null as null | (() => void),
  /** 用例手里的那根线：调它就等于运行时报了一批新的待答审批。 */
  emitPending: null as null | ((requests: PendingRequest[], queuedPrompts: Pick<QueuedPrompt, 'id' | 'text' | 'origin'>[], reply?: null, terminals?: readonly import('@gugu/session-core/acp/client').TerminalState[], active?: import('@gugu/session-core/acp/client').TranscriptTurn | null) => void),
  /** 活运行时报的会话选项(live-options 的桩);默认三格都没有。 */
  readOptions: vi.fn(async (_id?: string, _includeAdvertisedCommands?: true): Promise<Record<string, unknown>> => ({ mode: null, model: null, effort: null })),
  /** D-31 The waits the host reported to the status writer, in order. */
  hostWaits: [] as Array<{ sessionId: string; id: string; open: boolean }>,
  /** 聊天腿的 agent 此刻在不在跑(write-bridge `acpSessionLive` 的桩)。 */
  acpLive: false as boolean | Error,
  /** 那台机器上这家的模型目录(session-discovery 的桩);设成 Error 就是目录读不到。 */
  catalog: null as Error | null,
  /** 唤醒(write-bridge `ensureAcpSessionLive` 的桩):默认 ❌ —— 谁走到这里就是叫醒了它。 */
  wake: vi.fn(async (_id: string): Promise<void> => {
    throw new Error('❌ 没开起来的会话不许走唤醒');
  }),
  /** The session life's pending rows, by message id (`sessionLife().read`); none unless a case queues some. */
  lifePending: [] as string[],
  lifeKind: 'ready' as string,
}));

const persistedQuestions = vi.hoisted(() => new Map<string, Settlement[]>());
const previewListeners = vi.hoisted(() => new Set<(id?: string) => void>());
vi.mock('./native-preview-events', () => ({
  onNativeMessagePreviewChanged: (listener: (id?: string) => void) => {
    previewListeners.add(listener);
    return () => { previewListeners.delete(listener); };
  },
}));
// The journal lives under the app's data directory; these sessions keep none.
vi.mock('../sessions/session-journal', () => ({
  ensureJournal: async () => undefined,
  journalHasTurns: () => false,
  journalLocator: (sessionId: string) => ({ harness: 'gugu', providerSessionId: sessionId, roots: [] }),
  onJournalWritten: () => () => undefined,
  onTurnHeld: () => () => undefined,
}));
vi.mock('./convert-journals', () => ({ convertJournalOnce: (sessionId: string) => state.convert(sessionId) }));
vi.mock('../apps/app-bridge-relay', () => ({ requestAppInstallConsent: vi.fn(), closeAppInstallConsent: vi.fn() }));
vi.mock('@renderer/features/apps/install-consent', () => ({ askInShell: vi.fn(), installConsentPrompt: vi.fn() }));
vi.mock('../sessions/agent-question-store', () => ({
  readAgentQuestionRecords: (id: string) => persistedQuestions.get(id) ?? [],
  rememberAgentQuestion: (id: string, item: PendingRequest | Settlement) => {
    if (item.origin?.source !== 'agent-question') return;
    const items = persistedQuestions.get(id) ?? [];
    if (!items.some(old => old.itemId === item.itemId)) persistedQuestions.set(id, [...items, 'state' in item ? item : { ...item, state: 'pending', optionId: null, resolvedBy: null, resolvedAt: null } as Settlement]);
  },
  settleAgentQuestionRecord: (id: string, itemId: string, result: { state: Settlement['state']; optionId: string | null; by: string | null }) => {
    persistedQuestions.set(id, (persistedQuestions.get(id) ?? []).map(item => item.itemId === itemId ? { ...item, state: result.state, optionId: result.optionId, resolvedBy: result.by } : item));
  },
}));

vi.mock('../sessions/session-conversation-read', () => ({ nativeConversationReadSummary: () => ({ nativeUnreadKeys: state.nativeUnread, nativeUnreadAliases: {}, nativeOwnerNotificationUnreadCount: 0, nativeOwnerNotifications: [] }) }));
const notificationFiles = vi.hoisted(() => new Map<string, string[]>());
vi.mock('../sessions/owner-notifications', () => ({ ownerNotificationFile: async (sessionId: string, path: string) => notificationFiles.get(sessionId)?.includes(path) ?? false }));
vi.mock('../sessions/session-conversation-activity', () => ({ nativeConversationActivity: () => null }));


// The session index has tests of its own (session-index.db.test.ts); here the timelines it follows are fakes.
const index = vi.hoisted(() => ({ prepare: vi.fn(async () => {}), count: vi.fn(() => 0), fold: vi.fn(async () => {}) }));
vi.mock('../session-index/session-index', () => ({
  followSessionIndex: () => () => {},
  prepareSessionIndex: index.prepare,
  indexedTurnCount: index.count,
  indexFoldedRecord: index.fold,
}));
// The fake database below is written by replacing its arrays, which nothing can observe: as after another connection's
// commit, every row is read again. What a real database notes is in `session-list.db.test.ts`.
vi.mock('./session-list-changes', () => ({ takeSessionListChanges: () => 'all' }));
vi.mock('@main/db/client', () => ({
  db: {
    select: () => ({
      from: () => ({
        innerJoin: () => ({
          where: () => ({ orderBy: () => ({ limit: () => ({ all: () => state.rows.map((row) => ({ ...row })) }) }) }),
        }),
        where: () => ({ orderBy: () => ({ all: () => [...new Map([
          ...state.rows.map(row => [row.project.id, row.project] as const),
          ...state.projects.map(project => [project.id, project] as const),
        ]).values()].map(project => ({ ...project })) }) }),
      }),
    }),
  },
}));

vi.mock('../sessions/session-pending', async (importOriginal) => ({ ...await importOriginal<object>(), isLifeSession: () => true }));
// The fake db above answers list reads only: a session's runtime is read from the same rows.
vi.mock('../sessions/session-row-readers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../sessions/session-row-readers')>();
  return { ...actual, sessionRuntime: (sessionId: string) => {
    const one = state.rows.find(row => row.session.id === sessionId);
    return one ? actual.summaryRuntime(one.session.runtime as string | null) : null;
  } };
});
const originalTurn = vi.hoisted(() => Symbol());
vi.mock('@main/core/sessions/session-life', () => ({ sessionLife: () => ({
  busyTurn: () => originalTurn,
  historyOpened: async () => undefined,
  said: () => undefined,
  read: () => ({ kind: state.lifeKind, pending: { items: state.lifePending.map((messageId) => ({ messageId })) } }),
  enqueue: state.forkEnqueue,
}) }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
// No Electron app: the timeline archive is not kept (`archive-store.ts` root), as in any node test.
vi.mock('electron', () => ({ app: undefined }));
const openedOutputs = vi.hoisted(() => new Map<string, ({ kind: 'file'; path: string } | { kind: 'page'; url: string })[]>());
vi.mock('../sessions/session-outputs', () => ({
  sessionOutputs: async (sessionId: string) => openedOutputs.get(sessionId) ?? [],
  sessionOpenedFile: async (sessionId: string, path: string) =>
    (openedOutputs.get(sessionId) ?? []).some((output) => output.kind === 'file' && output.path === path),
}));
vi.mock('../sessions/sendMessage', () => ({ sendMessage: (...args: unknown[]) => state.questionSend(...args), readAcceptedMessage: (...args: unknown[]) => state.acceptedMessage(...args) }));
vi.mock('@main/core/automations/repo', () => ({ listSessionSchedules: () => state.schedules }));
/** 主进程推给渲染层的事件的旁听者(tapMainEvents);用例直接调它们,等于「主进程广播了一条」。 */
const mainTaps = vi.hoisted(() => new Set<(channel: string, data: unknown) => void>());
vi.mock('@main/lib/events', () => ({
  events: { emit: vi.fn(), on: vi.fn(() => () => undefined) },
  tapMainEvents: (tap: (channel: string, data: unknown) => void) => {
    mainTaps.add(tap);
    return () => mainTaps.delete(tap);
  },
}));

const publicationListeners = vi.hoisted(() => new Set<(event: { sessionId: string; failures: string[] }) => void>());
vi.mock('../sessions/native-publication-host', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  onNativePublicationState: (listener: (event: { sessionId: string; failures: string[] }) => void) => {
    publicationListeners.add(listener);
    return () => { publicationListeners.delete(listener); };
  },
}));
function publicationChanged(event: { sessionId: string; failures: string[] }): void {
  for (const listener of publicationListeners) listener(event);
}

// 三家都是 runtime 注入 ⇒ 没有托管配置根。这里钉住那条事实，让用例不依赖真实插件表。
vi.mock('@gugu/session-core/agents/plugins/helpers', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveAgentHome: () => null,
}));
// 只有 claude 声明了终端提问的取消键(#6798、#7035)。
vi.mock('@main/core/agents/plugin-registry', () => ({
  isValidProviderId: (id: string) => id !== 'nope',
  getPlugin: (id: string) => {
    if (id === 'nope') throw new Error(`No plugin found for provider: ${id}`);
    const declared = id === 'claude';
    return {
      capabilities: {
        mcp: { kind: 'none' },
        // hermes 声明了权限档表(impl/hermes/permission-modes.ts 的 HERMES_PERMISSION_MODES 同形);别的家在这里都没声明。
        ...(id === 'hermes'
          ? { autoApprove: { kind: 'supported', modes: { edit: { id: 'default' }, 'full-access': { id: 'yolo' } } } }
          : {}),
        ...(id === 'review-provider'
          ? { autoApprove: { kind: 'supported', modes: { edit: { id: 'edit-native' }, 'ai-review': { id: 'review-native' } } } }
          : {}),
        sessionBundle: {
          injectionMode: 'runtime',
          configRoot: undefined,
          ...(declared ? { sessionTuiQuestionAnswer: { cancel: '\u001b', settleMs: 20, maxWaitMs: 2000, evidence: 'x' } } : {}),
        },
      },
      behavior: { sessionBundle: {} },
    };
  },
}));

// ❌ 不用 importOriginal:真 write-bridge 会把 ACP 运行时宿主(electron app-scope)一起拉起来,
// 而这一组用例问的是服务层的账,不是写侧的实现。桩里自带同一个错误类型,`instanceof` 仍然成立
// (被测模块和用例拿到的是同一个被 mock 的模块对象)。
const sendNow = vi.hoisted(() => vi.fn(async (_sessionId: string, _messageId: string) => {}));
vi.mock('./conversation-queue', () => ({ sendNowEndingTurn: sendNow, makeRoomForInsert: vi.fn(async () => {}) }));
vi.mock('./write-bridge', () => {
  class SessionWriteError extends Error {
    readonly code: string;
    constructor(code: string, message: string, readonly admission = 'uncertain') {
      super(message);
      this.name = 'SessionWriteError';
      this.code = code;
    }
  }
  return {
    SessionWriteError,
    deliverSessionText: (...args: unknown[]) => state.deliverText(...args),
    acpSessionLive: async () => { if (state.acpLive instanceof Error) throw state.acpLive; return state.acpLive; },
    ensureAcpSessionLive: (id: string) => state.wake(id),
    deliverPermissionDecision: (...args: unknown[]) => state.deliverPermission(...args),
    permissionChannelError: (...args: unknown[]) => state.permissionChannelError(...args),
    prepareQuestionAnswer: (...args: unknown[]) => state.prepareQuestion(...args),
    deliverQuestionAnswer: (...args: unknown[]) => state.deliverQuestion(...args),
  };
});

// 同 write-bridge 的理由:真 live-permissions 会把 ACP 运行时宿主(electron app-scope)拉起来。
// service.ts 静态引 live-options ⇒ 会拖进 ACP 宿主(取 electron app 作用域),
// 这个文件根本不测那条路。与 live-permissions 同一条理由、同一种挡法。
vi.mock('@main/core/agent-status/agent-status-writer', () => ({
  agentStatusWriter: { reportHostWait: (wait: { sessionId: string; id: string; open: boolean }) => state.hostWaits.push(wait) },
}));
vi.mock('./live-options', () => ({
  SessionOptionsError: class extends Error { code = 'x' },
  readSessionOptions: (id: string, includeAdvertisedCommands?: true) => state.readOptions(id, includeAdvertisedCommands),
  setSessionOption: async () => ({ mode: null, model: null, effort: null }),
}));

// 起会话失败的原因码:真实现读 kv 表,这里只要一张账。
const startFailures = vi.hoisted(() => new Map<string, string>());
vi.mock('./start-failures', () => ({
  readStartFailure: (id: string) => startFailures.get(id) ?? null,
  recordStartFailure: (id: string, code: string) => startFailures.set(id, code),
  clearStartFailure: (id: string) => startFailures.delete(id),
}));

const startCalls = vi.hoisted(() => [] as string[]);
vi.mock('./create-session', () => ({
  createModels: state.createModels,
  startSession: async (id: string) => {
    startCalls.push(id);
    return { ok: true, value: { started: true } };
  },
}));
vi.mock('@main/core/sessions/platform-model-selection', () => ({
  sessionPlatformModel: async () => ({ modelId: 'gpt-5' }),
}));
vi.mock('@main/core/agents/session-discovery', () => ({
  listLocalModels: async () => {
    if (state.catalog) throw state.catalog;
    return { models: [{ id: 'platform:gpt-5', name: 'GPT-5' }] };
  },
}));
// 真实现要把平台模型目录、agent 控制器一起拉进来;这一组只问「附没附上菜单」。
vi.mock('./session-model-menu', () => ({
  readSessionModelMenu: async (sessionId: string) => ({ agentName: `menu-of-${sessionId}`, platformModels: [], ownCatalog: null, ownAuth: null }),
  readSessionPermissionAgentName: async (providerId: string) => `host-name-of-${providerId}`,
}));

// 本机名录:只有 conv-1 有 agent 身份。
const roster = vi.hoisted(() => ({ read: async (): Promise<Map<string, string>> => new Map([['conv-1', 'user:agent-1']]) }));
vi.mock('@main/core/sessionpage/sessionpage-session-agent', () => ({
  agentIdsBySession: () => roster.read(),
  // The same roster read, with each agent's private chat with the person (conv-1's is dm-1).
  sessionAgents: async () => new Map([...(await roster.read())].map(([sessionId, agentId]) => [sessionId, { agentId, chatId: sessionId === 'conv-1' ? 'dm-1' : null }])),
}));
vi.mock('./live-permissions', () => ({
  watchSessionState: async (
    conversationId: string,
    onChange: (requests: PendingRequest[], queuedPrompts: Pick<QueuedPrompt, 'id' | 'text' | 'origin'>[], reply?: null, terminals?: readonly import('@gugu/session-core/acp/client').TerminalState[], active?: import('@gugu/session-core/acp/client').TranscriptTurn | null) => void,
    onRead: () => void = () => undefined
  ) => {
    state.pendingWatchCalls.push(conversationId);
    if (!state.pendingWatchAvailable) {
      onRead();
      return null;
    }
    state.emitPending = (requests, queue, reply, terminals = [], active) => onChange(requests, queue, reply, terminals, active);
    state.readLive = onRead;
    if (!state.liveReadHeld) onRead();
    return {
      dispose: () => {
        state.pendingWatchDisposed += 1;
        state.emitPending = null;
      },
    };
  },
}));

const { SessionWriteError } = await import('./write-bridge');
const service = await import('./service');
const { archivedPreview, readNewestTurns } = await import('./timeline-entries');
const { log } = await import('@main/lib/logger');
const broadcast = (channel: string, data: unknown) => {
  for (const tap of [...mainTaps]) tap(channel, data);
};

function row(overrides: Partial<Row> = {}): {
  session: Row;
  project: { id: string; name: string; path: string };
} {
  const session: Row = {
    id: 'conv-1',
    title: '会话一',
    provider: 'claude',
    providerSessionId: 'sess-1',
    runtime: 'acp',
    agentStatus: 'idle',
    lastInteractedAt: '2026-09-04T00:00:00Z',
    projectId: 'proj-1',
    ...overrides,
  };
  // A task's name lives in its pending-bind record (session-name.ts); the fixture title is that name.
  session.config = { agentDisplayName: session.title, ...(overrides.config as object | undefined) };
  return {
    session,
    project: { id: session.projectId, name: 'demo', path: '/repo/demo' },
  };
}

/** 最小 timeline 桩：结算是真的 CAS（这一条正是被测服务所依赖的不变量）。 */
function makeTimeline(onCatchUp: () => void = () => undefined) {
  const settlements = new Map<string, Settlement>();
  let queuedPrompts: { id: string; text: string }[] = [];
  const listeners = new Set<(result: TimelineAfterResult) => void>();
  const timeline: SessionTimeline & { disposed: number; listenerCount: () => number } = {
    epoch: 'e1',
    disposed: 0,
    listenerCount: () => listeners.size,
    syncInserts: () => undefined,
    getCursor: () => ({ epoch: 'e1', seq: 0 }),
    getSnapshot: async (): Promise<TimelineSnapshot> => ({
      cursor: { epoch: 'e1', seq: 0 },
      turns: [],
      settlements: [...settlements.values()],
      hasOlder: false,
      queuedPrompts,
    }),
    getSettlements: () => [...settlements.values()],
    getAfter: async (cursor: RecordCursor): Promise<TimelineAfterResult> => ({
      ok: true,
      batch: { from: cursor.seq, cursor, turns: [], removedTurnIds: [], settlements: [] },
    }),
    getOlder: async ({ beforeTurnId }: { beforeTurnId: string; limit?: number }) => ({
      epoch: 'e1',
      turns: [],
      // 把入参回显出来,用例才判得出「服务层把 beforeTurnId 原样递下去了」。
      hasOlder: beforeTurnId === 'has-more',
    }),
    async *pages() { yield []; },
    findTurn: async () => undefined,
    hear: async () => [],
    onSaid: () => () => {},
    subscribe: (_cursor, listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    settle: ({ itemId, optionId, by, note }) => {
      const existing = settlements.get(itemId);
      if (existing && existing.state !== 'pending') return { ok: false, existing };
      const settlement: Settlement = {
        ...(existing ?? { itemId }),
        itemId,
        state: 'resolved',
        optionId,
        resolvedBy: by,
        resolvedAt: 1,
        ...(note ? { note } : {}),
      };
      settlements.set(itemId, settlement);
      return { ok: true, settlement };
    },
    // 两个动词照真语义建模，别都做成"删掉" —— 那样"放回可答"与"已取消"在断言里长得一样，
    // 而这两者的区别正是这条通道要守的东西。
    cancelSettlement: (itemId) => {
      const existing = settlements.get(itemId);
      if (!existing) return;
      settlements.set(itemId, {
        ...existing,
        state: 'cancelled',
        optionId: null,
        resolvedBy: null,
        resolvedAt: 2,
      });
    },
    // 照真语义建模：报进来的落 pending，报过又消失的 pending 转 cancelled。
    // 做成"照单全收"会让"已答的不许被拉回 pending"这条不变量在断言里消失。
    syncPendingRequests: (requests) => {
      const present = new Set(requests.map((request) => request.itemId));
      for (const request of requests) {
        const existing = settlements.get(request.itemId);
        if (existing && existing.state !== 'pending') continue;
        settlements.set(request.itemId, {
          itemId: request.itemId,
          kind: request.kind,
          title: request.title,
          ...(request.options.length > 0 ? { options: request.options } : {}),
          ...(request.origin ? { origin: request.origin } : {}),
          ...(request.questions ? { questions: request.questions, askedAt: request.askedAt } : {}),
          ...(request.skippable === true ? { skippable: true } : {}),
          ...(request.canDiscuss === true ? { canDiscuss: true } : {}),
          state: 'pending',
          optionId: null,
          resolvedBy: null,
          resolvedAt: null,
        });
      }
      for (const [itemId, settlement] of settlements) {
        if (present.has(itemId) || settlement.state !== 'pending') continue;
        settlements.set(itemId, { ...settlement, state: 'cancelled', resolvedAt: 3 });
      }
    },
    syncTerminals: () => {},
    syncLiveReply: () => undefined,
    syncActiveTurn: () => undefined,
    syncSettledTurn: () => undefined,
    syncRuntime: () => undefined,
    syncQueuedPrompts: (prompts) => {
      queuedPrompts = prompts.map(({ id, text }) => ({ id, text }));
    },
    releaseSettlement: (itemId) => {
      const existing = settlements.get(itemId);
      if (!existing || existing.state !== 'resolved') return;
      settlements.set(itemId, {
        ...existing,
        state: existing.resultRecorded ? 'cancelled' : 'pending',
        optionId: null,
        resolvedBy: null,
        resolvedAt: existing.resultRecorded ? 6 : null,
      });
    },
    catchUp: async () => onCatchUp(),
    questionOpen: (itemId) => {
      const existing = settlements.get(itemId);
      return !!existing?.questions && !existing.resultRecorded && existing.state !== 'cancelled';
    },
    dispose: async () => {
      timeline.disposed += 1;
    },
  };
  const emit = (result: TimelineAfterResult) => {
    for (const listener of listeners) listener(result);
  };
  /**
   * 记录里这道提问出了结果(provider 写下 tool_result),照真 timeline:选择器关了;认领过的照旧,
   * 没人认领的:正常结束 = 在别处答了(resolved,不知是谁),失败(拒答 / 被停)= 作废。
   */
  const record = (itemId: string, status: 'completed' | 'failed' = 'completed') => {
    const existing = settlements.get(itemId)!;
    settlements.set(itemId, existing.state === 'pending'
      ? { ...existing, resultRecorded: true, state: status === 'completed' ? 'resolved' : 'cancelled', resolvedAt: 5 }
      : { ...existing, resultRecorded: true });
  };
  const put = (settlement: Settlement) => settlements.set(settlement.itemId, settlement);
  return { timeline, emit, record, put };
}

describe('session timeline service', () => {
  beforeEach(() => {
    persistedQuestions.clear();
    service.resetSessionTimelineService();
    service.setSessionTimelineFactory(null);
    service.setConnectionConfigRootResolver(null);
    state.pendingWatchAvailable = true;
    state.liveReadHeld = false;
    state.readLive = null;
    state.pendingWatchCalls = [];
    state.pendingWatchDisposed = 0;
    state.emitPending = null;
    state.nativeUnread = [];
    state.rows = [row()];
    state.lifePending = [];
    state.lifeKind = 'ready';
    state.projects = [];
    state.deliverText = vi.fn(async () => ({ accepted: 'started' as const }));
    state.forkEnqueue.mockReset().mockImplementation(forkStore.enqueue);
    state.createModels.mockReset();
    state.convert.mockReset().mockResolvedValue('skipped');
    state.deliverPermission = vi.fn(async () => undefined);
    state.prepareQuestion = vi.fn();
    state.deliverQuestion = vi.fn();
    state.permissionChannelError = vi.fn(() => null);
    state.questionSend.mockReset().mockResolvedValue({ status: 'delivered' });
    state.acceptedMessage.mockReset();
    state.acpLive = false;
    state.wake.mockReset().mockImplementation(async () => {
      throw new Error('❌ 没开起来的会话不许走唤醒');
    });
    state.readOptions.mockClear();
  });

  it('waits for the current turn facts before deciding whether a cold session already ran', async () => {
    let ready!: () => void;
    index.count.mockClear().mockReturnValueOnce(1);
    index.prepare.mockImplementationOnce(() => new Promise<void>(resolve => { ready = resolve; }));

    const ran = service.sessionHasRecordedTurn('conv-1');
    expect(index.count).not.toHaveBeenCalled();
    ready();
    await expect(ran).resolves.toBe(true);
  });

  it('previews only archived records, without opening an active task', async () => {
    const { timeline } = makeTimeline();
    const base = await timeline.getSnapshot();
    const factory = vi.fn(async () => timeline);
    service.setSessionTimelineFactory(factory);
    await expect(archivedPreview('conv-1')).rejects.toThrow('session_not_archived');
    expect(factory).not.toHaveBeenCalled();
    state.rows = [row()];
    state.rows[0].session.archivedAt = '2026-12-29T00:00:00Z';
    timeline.getSnapshot = async () => ({ ...base, turns: [{ id: 't', seq: 1, initiator: 'user', items: [
      { kind: 'message', id: 'msg', seq: 0, role: 'user', text: 'preview', at: 300 },
    ] }] });
    await expect(archivedPreview('conv-1')).resolves.toEqual([{ id: 'msg', mine: true, text: 'preview' }]);
  });

  it('uses the open record to detect an already-started session while indexing is pending', async () => {
    const { timeline } = makeTimeline();
    const base = (await timeline.getSnapshot());
    timeline.getSnapshot = async () => ({ ...base, turns: [{ id: 'first', seq: 1, initiator: 'user', items: [] }] });
    service.setSessionTimelineFactory(async () => timeline);

    const opened = await service.snapshot({ conversationId: 'conv-1' });
    expect(opened.ok).toBe(true);
    await expect(service.sessionHasRecordedTurn('conv-1')).resolves.toBe(true);
  });

  it('an open timeline without a turn asks the record as it is now, and a record that cannot be read is not "never ran"', async () => {
    const { timeline } = makeTimeline();
    const base = await timeline.getSnapshot();
    timeline.getSnapshot = async () => ({ ...base, turns: [] });
    service.setSessionTimelineFactory(async () => timeline);
    expect((await service.snapshot({ conversationId: 'conv-1' })).ok).toBe(true);

    index.count.mockReturnValue(0);
    index.fold.mockImplementationOnce(async () => { index.count.mockReturnValue(1); });
    await expect(service.sessionHasRecordedTurn('conv-1')).resolves.toBe(true);
    index.count.mockReturnValue(0);
    index.fold.mockRejectedValueOnce(new Error('database is locked'));
    await expect(service.sessionHasRecordedTurn('conv-1')).rejects.toThrow('database is locked');
  });

  it('a reader that merges terminals by id gets only the changed ones and ends up holding what the whole list says', async () => {
    const { createSessionRecordSource, createSessionTimeline } = await import('@gugu/session-core/session-record');
    const { applyBatch, applySnapshot, emptyAgentWatchTimeline } = await import('../../../../../src/components/session-watch/agent-watch-store');
    const root = await mkdtemp(join(tmpdir(), 'claude-terminal-patch-'));
    await writeFile(join(root, 'record.jsonl'), JSON.stringify({ type: 'user', uuid: 'q', parentUuid: null, sessionId: 'record',
      timestamp: '2026-10-31T00:00:00Z', message: { id: 'q', role: 'user', content: [{ type: 'text', text: 'run things' }] } }) + '\n');
    const timeline = await createSessionTimeline(createSessionRecordSource({ harness: 'claude', providerSessionId: 'record', roots: [root] }), { sessionId: 'conv-t' });
    try {
      const terminal = (terminalId: string, output: string) => ({ terminalId, owner: 'agent' as const, canKill: false,
        command: 'echo', args: [], cwd: '/w', output, truncated: false, exitStatus: null });
      timeline.syncTerminals([terminal('a', 'one'), terminal('b', 'LONG_OUTPUT_OF_B')]);
      const snapshot = (await timeline.getSnapshot());
      let held = applySnapshot(emptyAgentWatchTimeline(), snapshot);

      // Only `a` grows: the merging reader is sent `a` and the order; one that does not merge, the whole list.
      timeline.syncTerminals([terminal('a', 'one two'), terminal('b', 'LONG_OUTPUT_OF_B')]);
      const patch = (await timeline.getAfter(snapshot.cursor, { terminalPatch: true }));
      expect(patch).toMatchObject({ ok: true, batch: { terminalIds: ['a', 'b'], terminals: [terminal('a', 'one two')] } });
      const whole = (await timeline.getAfter(snapshot.cursor));
      expect(whole.ok && whole.batch.terminals?.map((one) => one.terminalId)).toEqual(['a', 'b']);
      expect(whole.ok && 'terminalIds' in whole.batch).toBe(false);
      held = applyBatch(held, (patch as Extract<typeof patch, { ok: true }>).batch);
      expect(held.terminals).toEqual([terminal('a', 'one two'), terminal('b', 'LONG_OUTPUT_OF_B')]);

      // Nothing changed since: nothing travels (absent = unchanged). `b` goes away: the order says so.
      const now = (await timeline.getSnapshot()).cursor;
      timeline.syncQueuedPrompts([{ id: 'q1', clientMessageId: 'c1', text: 'next' }]);
      const quiet = (await timeline.getAfter(now, { terminalPatch: true }));
      expect(quiet.ok && quiet.batch.terminals).toBeUndefined();
      timeline.syncTerminals([terminal('a', 'one two')]);
      const gone = (await timeline.getAfter(now, { terminalPatch: true }));
      expect(gone).toMatchObject({ ok: true, batch: { terminalIds: ['a'], terminals: [] } });
      held = applyBatch(held, (gone as Extract<typeof gone, { ok: true }>).batch);
      expect(held.terminals.map((one) => one.terminalId)).toEqual(['a']);
      // A name the reader neither holds nor is sent: a batch was lost in between, read the snapshot again.
      expect(applyBatch(held, { from: 9, cursor: { epoch: now.epoch, seq: 10 }, turns: [], removedTurnIds: [], settlements: [],
        terminalIds: ['a', 'lost'], terminals: [] }).needsSnapshot).toBe('gap');
    } finally {
      timeline.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  // @@@convert-before-fold: a session a build before v2 wrote (its v1 journal) is folded only once it is converted; a fold
  // opened before would be switched away from under the page, which then showed nothing until the refold.
  it('opens a session\'s timeline only once its v1 journal is converted', async () => {
    state.rows = [row({ runtime: 'acp' })];
    let converted!: () => void;
    state.convert.mockImplementationOnce(() => new Promise((resolve) => { converted = () => resolve('converted'); }));
    const factory = vi.fn(async () => makeTimeline().timeline);
    service.setSessionTimelineFactory(factory);
    const opened = service.snapshot({ conversationId: 'conv-1' });
    await vi.waitFor(() => expect(state.convert).toHaveBeenCalledWith('conv-1'));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(factory).not.toHaveBeenCalled();
    converted();
    await expect(opened).resolves.toMatchObject({ ok: true });
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('#2007 keeps cold native preview subscriptions independent of full timeline watchers', async () => {
    state.rows = [row({ runtime: 'acp' })];
    const factory = vi.fn(async () => { throw new Error('Must not build a complete timeline'); });
    service.setSessionTimelineFactory(factory);
    const changed = vi.fn();
    await expect(service.subscribePreview({ conversationId: 'conv-1', subscriptionId: 'compact-watch', cursor: null }, changed))
      .resolves.toMatchObject({ ok: true });
    const invalidation = [...previewListeners][0]!;
    invalidation('other');
    expect(changed).not.toHaveBeenCalled();
    invalidation('conv-1');
    invalidation(); // Worker restart invalidates the small projection, without starting a new worker.
    const { sessionChangedChannel } = await import('@shared/core/sessions/sessionEvents');
    for (const tap of mainTaps) tap(sessionChangedChannel.name, { sessionId: 'conv-1', changes: { nativeLastMessage: true } });
    expect(changed).toHaveBeenCalledTimes(3);
    service.unsubscribe('compact-watch');
    invalidation('conv-1'); // A queued callback cannot revive a closed preview.
    expect(changed).toHaveBeenCalledTimes(3);
    expect(previewListeners.size).toBe(0);
    expect(factory).not.toHaveBeenCalled();
    expect(state.pendingWatchCalls).toEqual([]);
    expect(state.wake).not.toHaveBeenCalled();
  });

  it('previews an ACP session from its timeline, the latest committed turn included', async () => {
    const { readSessionPreview } = await import('./preview-rpc');
    state.rows = [row({ runtime: 'acp' })];
    const recorded = { id: 'old', seq: 0, initiator: 'user' as const,
      items: [{ kind: 'message' as const, id: 'old:input', seq: 0, role: 'user' as const, text: '<gugu_delivery route="chat" msg="msg:old"><![CDATA[old]]></gugu_delivery>' }],
      outcome: { kind: 'error' as const, reason: 'prompt_failed' as const } };
    const cancelled = { ...recorded, id: 'conv-1:turn:9', seq: 1,
      items: [{ ...recorded.items[0]!, id: 'conv-1:turn:9:input', text: '<gugu_delivery route="chat" msg="msg:new"><![CDATA[new]]></gugu_delivery>' }],
      outcome: { kind: 'cancelled' as const, reason: 'cancelled' as const } };
    const fake = makeTimeline();
    const snapshot = (await fake.timeline.getSnapshot());
    fake.timeline.getSnapshot = async () => ({ ...snapshot, turns: [recorded, cancelled] });
    service.setSessionTimelineFactory(async () => fake.timeline);
    state.pendingWatchAvailable = false;
    expect(await readSessionPreview('conv-1')).toMatchObject({ ok: true, value: {
      running: false, ended: cancelled.outcome, entries: [{ kind: 'prompt', messageId: 'msg:old' }, { kind: 'prompt', messageId: 'msg:new' }],
    } });
    expect(state.wake).not.toHaveBeenCalled();
  });

  it('listSessions 按 projects 分组，supported 如实', async () => {
    state.rows = [
      row(),
      row({ id: 'conv-2', provider: 'gemini', projectId: 'proj-1' }),
      row({ id: 'conv-3', provider: 'codex', providerSessionId: null, projectId: 'proj-2' }),
    ];
    const result = await service.listSessions();
    expect(result.projects.map((p) => p.id)).toEqual(['proj-1', 'proj-2']);
    const byId = new Map(result.sessions.map((s) => [s.conversationId, s]));
    expect(byId.get('conv-1')?.supported).toBe(true);
    expect(byId.get('conv-2')?.supported).toBe(false);
    expect(byId.get('conv-2')?.unsupportedReason).toContain('gemini');
    // 没有 provider 会话 id ⇒ 没有记录可读，但要说清是这一种，不是「不认识 codex」。
    expect(byId.get('conv-3')?.unsupportedReason).toContain('尚未真正开出会话');
    expect(byId.get('conv-1')?.harness).toBe('claude');
    // 行上带 agent 的 id(名录里的绑定;显示名由看的一端去云端取),没有身份的是 null。
    expect(byId.get('conv-1')?.agent).toEqual({ userId: 'agent-1' });
    expect(byId.get('conv-2')?.agent).toBeNull();
    // P4: the row says its conversation (the person's private chat with its agent) — what every machine and the phone read
    // for the task's Apps; a session with no agent has none.
    expect([byId.get('conv-1')?.chatId, byId.get('conv-2')?.chatId]).toEqual(['dm-1', undefined]);
  });

  it('心跳摘要那一份(listSessionStates)不读名录、不报 agent', () => {
    state.rows = [row()];
    expect(service.listSessionStates().sessions[0]).not.toHaveProperty('agent');
  });

  it('#7221 行上带它给自己排的定时摘要(心跳那一份也带:机器离线时手机看的就是它);没有就是 null', () => {
    const nextRunAt = Date.UTC(2026, 9, 19, 2, 30);
    state.rows = [row(), row({ id: 'conv-2' })];
    state.schedules = [
      { id: 'a-1', sessionId: 'conv-1', title: '检查 CI 结果', prompt: 'look', trigger: { expr: '', at: nextRunAt }, enabled: true, nextRunAt, lastRun: null },
    ];
    try {
      const byId = new Map(service.listSessionStates().sessions.map((s) => [s.conversationId, s]));
      expect(byId.get('conv-1')?.schedule).toEqual({ count: 1, nextAt: new Date(nextRunAt).toISOString(), title: '检查 CI 结果', attention: null });
      expect(byId.get('conv-2')?.schedule).toBeNull();
    } finally {
      state.schedules = [];
    }
  });

  it('#6985 还没开过会话的项目也列出来(手机新建会话只能挑列出来的项目);有会话的项目在前、不重复', async () => {
    state.rows = [row({ projectId: 'proj-1' })];
    state.projects = [
      { id: 'proj-new', name: 'demo', path: '/home/tester/demo' },
      { id: 'proj-1', name: 'p1', path: '/p1' },
      // 隐式任务工作区:没会话时不算一个项目(侧栏也不列)。
      { id: '00000000-0000-4000-8000-000000000001', name: '任务工作区', path: '/home/tester/task-home' },
    ];
    const result = await service.listSessions();
    expect(result.projects.map((p) => p.id)).toEqual(['proj-1', 'proj-new']);
    expect(result.projects.find((p) => p.id === 'proj-new')).toEqual({ id: 'proj-new', name: 'demo', path: '/home/tester/demo' });
    expect(result.sessions).toHaveLength(1);
  });

  it('没装记录源时 fail loud，不返回空时间线', async () => {
    const result = await service.snapshot({ conversationId: 'conv-1' });
    expect(result).toEqual({
      ok: false,
      error: { code: 'timeline_unavailable', message: expect.any(String) },
    });
  });

  // @@@unreachable-journal: a journal behind a disk not connected is said as such, with the link to look at: readers say
  // where it is and offer a retry, never a generic read failure retried in silence.
  it('a journal behind a disk not connected is journal_unreachable, its message the link', async () => {
    const { JournalUnreachableError } = await import('@gugu/session-core/session-record');
    service.setSessionTimelineFactory(async () => { throw new JournalUnreachableError('/data/session-journal/conv-1.jsonl', '/data/session-journal'); });
    expect(await service.snapshot({ conversationId: 'conv-1' })).toEqual({
      ok: false, error: { code: 'journal_unreachable', message: '/data/session-journal' } });
    // Through the fold process the error keeps its name and link (fold-client `errorFrom`).
    service.setSessionTimelineFactory(async () => { throw Object.assign(new Error('unreachable'), { name: 'JournalUnreachableError', link: '/data/j' }); });
    expect(await service.snapshot({ conversationId: 'conv-1' })).toMatchObject({ ok: false, error: { code: 'journal_unreachable', message: '/data/j' } });
  });

  it('找不到会话报 session_not_found', async () => {
    service.setSessionTimelineFactory(async () => makeTimeline().timeline);
    expect(await service.snapshot({ conversationId: 'nope' })).toMatchObject({
      error: { code: 'session_not_found' },
    });
  });

  it('does not expose the session identifier when an approval answer has no session', async () => {
    expect(await service.respond({
      conversationId: 'private-session-identifier', itemId: 'ask-1', optionId: 'decline', kind: 'permission', by: 'desktop',
    })).toEqual({ ok: false, error: { code: 'session_not_found', message: '这台机器上没有这条会话' } });
  });

  it('没有记录可读(这一家没接 / 还没开起来)也打得开:快照是第一句话,❌ record_unsupported', async () => {
    const factory = vi.fn(async () => makeTimeline().timeline);
    service.setSessionTimelineFactory(factory);
    state.rows = [row({ provider: 'gemini', config: { type: 'acp', firstUtterance: '看看这张图 @[a.png](/r/a.png)' } })];
    const unsupported = await service.snapshot({ conversationId: 'conv-1' });
    expect(unsupported).toMatchObject({ ok: true, value: { hasOlder: false, settlements: [] } });
    const turns = unsupported.ok ? unsupported.value.turns : [];
    expect(turns).toHaveLength(1);
    expect(turns[0]!.items[0]).toMatchObject({ kind: 'message', role: 'user', text: '看看这张图 @[a.png](/r/a.png)' });
    expect(factory).not.toHaveBeenCalled();

    state.rows = [row({ providerSessionId: null, config: { type: 'acp', initialQueue: [{ text: 'hi' }] } })];
    expect(await service.snapshot({ conversationId: 'conv-1' })).toMatchObject({ ok: true });
    // 还没开出来的会话没有可回答的请求:如实说,❌ 抛。
    await expect(
      service.respond({ conversationId: 'conv-1', itemId: 'x', optionId: 'y', kind: 'permission', by: 'desktop' })
    ).resolves.toMatchObject({ ok: false, error: { code: 'session_not_started' } });
  });

  it('an ACP session the session life holds a message for opens on its journal, which draws it; a stand-in only when none is held', async () => {
    const factory = vi.fn(async () => makeTimeline().timeline);
    service.setSessionTimelineFactory(factory);
    const read = async () => {
      const result = await service.snapshot({ conversationId: 'conv-held' });
      service.resetSessionTimelineService();
      service.setSessionTimelineFactory(factory);
      if (!result.ok) return result;
      return { standIn: result.value.cursor.epoch.startsWith('stand-in:'),
        texts: result.value.turns.flatMap((turn) => turn.items.map((item) => (item as { text?: string }).text)) };
    };
    // Its own session: a message the host held stays held for that session (session-inserts.ts), for every later case.
    // A message held (the creation turn, or any other): the timeline draws it (`syncInserts`), which a stand-in takes not.
    state.rows = [row({ id: 'conv-held', providerSessionId: null, config: { type: 'acp', initialQueue: [{ text: 'hi' }], firstUtterance: 'hi' } })];
    state.lifePending = ['conv-held:creation:0'];
    expect(await read()).toEqual({ standIn: false, texts: [] });
    state.lifePending = ['msg-1'];
    expect(await read()).toEqual({ standIn: false, texts: [] });
    expect(factory).toHaveBeenCalledTimes(2);
    // Nothing holds it (never admitted, or withdrawn): the stand-in is the only place it is shown.
    state.lifePending = [];
    expect(await read()).toEqual({ standIn: true, texts: ['hi'] });
    // Words without a creation queue (a first turn with files) are sent afterwards as an ordinary input: before an agent
    // session exists nothing has taken them, their sender draws them.
    state.rows = [row({ id: 'conv-held', providerSessionId: null, config: { type: 'acp', firstUtterance: 'hi' } })];
    expect(await read()).toEqual({ standIn: true, texts: [] });
    // A terminal leg has no pending rows: its stand-in always says it.
    state.rows = [row({ id: 'conv-held', runtime: 'pty', providerSessionId: null, config: { type: 'acp', firstUtterance: 'hi' } })];
    state.lifePending = ['conv-held:creation:0'];
    expect(await read()).toEqual({ standIn: true, texts: ['hi'] });
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it('a page that opened the stand-in while its first message with files is on its way reads no finished first turn, then follows to the journal once the host holds it', async () => {
    // The order the create box meets for a first turn with files (use-create-session-callback `filesAfterCreation`): the
    // session row is written with the words only (`firstUtterance`, no creation queue), the page subscribes, and only then
    // are the words sent as an ordinary input under the creation id. Rows and ids as the product writes them (gd#2493).
    // Its own session: a message the host held stays held for that session (session-inserts.ts).
    const factory = vi.fn(async () => makeTimeline().timeline);
    service.setSessionTimelineFactory(factory);
    state.rows = [row({ id: 'conv-files', providerSessionId: null, config: { type: 'acp', firstUtterance: 'hi', startupOrigin: 'session-page' } })];
    state.lifePending = [];
    const userTexts = (result: TimelineAfterResult) => (result.ok ? result.batch.turns : result.snapshot.turns)
      .flatMap((turn) => turn.items.filter((item) => item.kind === 'message' && item.role === 'user').map((item) => (item as { text: string }).text));
    const events: Array<{ result: TimelineAfterResult }> = [];
    expect(await service.subscribe({ conversationId: 'conv-files', subscriptionId: 'sub-1', cursor: UNKNOWN },
      (event) => events.push(event as never))).toMatchObject({ ok: true });
    // Still its sender's: ❌ a finished turn under the id the page draws it with.
    expect(userTexts(events.at(-1)!.result)).toEqual([]);

    const { sessionLifeViewChannel } = await import('@shared/core/sessions/sessionEvents');
    state.lifePending = ['conv-files:creation:0'];
    broadcast(sessionLifeViewChannel.name, { sessionId: 'conv-files' });
    // The host holds it now: the page follows to the journal, whose timeline draws it (a stand-in takes no inserts).
    // (This fake timeline pushes nothing on attach: that it was opened is the follow.)
    await awaitFact('the page followed to the journal', () => (factory.mock.calls.length > 0 ? true : undefined));
    expect(factory).toHaveBeenCalledTimes(1);
    service.unsubscribe('sub-1');
  });

  describe('the fold process ended under an open session (@@@fold-process-ended)', () => {
    const ended = (...reading: string[]) => Object.assign(new Error('Session timeline fold process exited (SIGABRT)'), { name: 'FoldProcessError', reading });
    /** `outcomes`: what each open after the first does, in order; then every one opens. */
    const openSession = async (outcomes: Array<Error | 'open'> = []) => {
      const opened: Array<{ timeline: ReturnType<typeof makeTimeline>['timeline']; onError: (error: unknown) => void }> = [];
      const factory = vi.fn(async ({ onError }: { onError?: (error: unknown) => void }) => {
        const outcome = factory.mock.calls.length === 1 ? 'open' : outcomes.shift() ?? 'open';
        if (outcome !== 'open') throw outcome;
        const { timeline } = makeTimeline();
        opened.push({ timeline, onError: onError! });
        return timeline;
      });
      service.setSessionTimelineFactory(factory);
      state.rows = [row()];
      const statuses: unknown[] = [];
      expect(await service.subscribe({ conversationId: 'conv-1', subscriptionId: 'sub-1', cursor: UNKNOWN }, () => {}, (status) => statuses.push(status))).toMatchObject({ ok: true });
      return { opened, factory, statuses };
    };
    const reading = (one: { timeline: { listenerCount(): number } } | undefined) => one?.timeline.listenerCount() === 1 || undefined;

    it('its subscription reads it again from the next process, and is told of no failure', async () => {
      const { opened, factory, statuses } = await openSession();
      opened[0]!.onError(ended());
      await awaitFact('the reader is on the next timeline, or told of a failure', () => reading(opened[1]) || statuses.length > 0 || undefined);
      expect(statuses).toEqual([]);
      expect(opened[0]!.timeline.listenerCount()).toBe(0);
      expect(opened[0]!.timeline.disposed).toBe(1);
      expect(factory).toHaveBeenCalledTimes(2);
      service.unsubscribe('sub-1');
    });

    it('asks again when the next process ends too before the session is open in it', async () => {
      const { opened, factory, statuses } = await openSession([ended(), ended()]);
      opened[0]!.onError(ended());
      await awaitFact('the reader is on the next timeline, or told of a failure', () => reading(opened[1]) || statuses.length > 0 || undefined);
      expect(statuses).toEqual([]);
      expect(factory).toHaveBeenCalledTimes(4);
      service.unsubscribe('sub-1');
    });

    it('stops after a few: a session that ends every process it is read in fails its reader', async () => {
      const { opened, factory, statuses } = await openSession(Array.from({ length: 20 }, () => ended('conv-1')));
      opened[0]!.onError(ended('conv-1'));
      await awaitFact('the reader is told', () => statuses.length > 0 || undefined);
      expect(statuses).toEqual([{ subscriptionId: 'sub-1', error: { code: 'record_watch_failed', message: 'Session timeline fold process exited (SIGABRT)' } }]);
      expect(factory).toHaveBeenCalledTimes(6);
    });

    it('counts the ends that come while the next timeline still waits for the live runtime, and stops after as many', async () => {
      const { opened, factory, statuses } = await openSession();
      state.liveReadHeld = true;
      for (let end = 0; end < 20 && statuses.length === 0; end += 1) {
        const last = opened.length;
        const read = state.readLive!;
        state.readLive = null;
        opened[last - 1]!.onError(ended('conv-1'));
        read();
        // The next one is registered, and its reader waits for the runtime's first reading.
        await awaitFact('the next timeline opened, or the reader was told', () => (opened.length > last && state.readLive !== null) || statuses.length > 0 || undefined);
      }
      expect(statuses).toEqual([{ subscriptionId: 'sub-1', error: { code: 'record_watch_failed', message: 'Session timeline fold process exited (SIGABRT)' } }]);
      expect(factory).toHaveBeenCalledTimes(6);
    });

    it('does not count the ends another session is why of: its reader goes on however many there are', async () => {
      const { opened, factory, statuses } = await openSession(Array.from({ length: 12 }, () => ended('conv-big')));
      opened[0]!.onError(ended('conv-big'));
      await awaitFact('the reader is on the next timeline, or told of a failure', () => reading(opened[1]) || statuses.length > 0 || undefined);
      expect(statuses).toEqual([]);
      expect(factory).toHaveBeenCalledTimes(14);
      service.unsubscribe('sub-1');
    });

    it('takes one end once, however many reads of the old timeline fail with it, and leaves the next timeline alone', async () => {
      const { opened, factory, statuses } = await openSession();
      for (let read = 0; read < 10; read += 1) opened[0]!.onError(ended());
      await awaitFact('the reader is on the next timeline, or told of a failure', () => reading(opened[1]) || statuses.length > 0 || undefined);
      for (let read = 0; read < 10; read += 1) opened[0]!.onError(ended());
      await Promise.resolve();
      expect(statuses).toEqual([]);
      expect(factory).toHaveBeenCalledTimes(2);
      expect(reading(opened[1])).toBe(true);
      service.unsubscribe('sub-1');
    });

    it('a process that ends after the fold opened and before its timeline is registered fails that open: the reader is not left on it', async () => {
      const { opened, factory, statuses } = await openSession();
      const { timeline: dead } = makeTimeline();
      service.setSessionTimelineFactory(async ({ onError }) => {
        service.setSessionTimelineFactory(factory);
        onError!(ended());
        return dead;
      });
      opened[0]!.onError(ended());
      await awaitFact('the reader is on a timeline, or told of a failure', () => reading(opened[1]) || dead.listenerCount() > 0 || statuses.length > 0 || undefined);
      expect(dead.listenerCount()).toBe(0);
      expect(dead.disposed).toBe(1);
      expect(statuses).toEqual([]);
      service.unsubscribe('sub-1');
    });

    // The old timeline fails with the process while its reader is on its way to the next one, which fails to open too.
    it.each([['the process', ended()], ['the record', new Error('EACCES')]])('a move under way when the process ends does not leave its reader on the old timeline: the next open failed by %s', async (_by, failure) => {
      const { opened, factory, statuses } = await openSession();
      service.setSessionTimelineFactory(async () => {
        service.setSessionTimelineFactory(factory);
        opened[0]!.onError(ended());
        throw failure;
      });
      const { closeEntry } = await import('./timeline-entries');
      const { sessionChangedChannel } = await import('@shared/core/sessions/sessionEvents');
      await closeEntry('conv-1');
      broadcast(sessionChangedChannel.name, { sessionId: 'conv-1', changes: {} });
      await awaitFact('the reader is on the next timeline, or told of a failure', () => reading(opened[1]) || statuses.length > 0 || undefined);
      if (_by === 'the process') expect(statuses).toEqual([]);
      else expect(statuses).toEqual([{ subscriptionId: 'sub-1', error: { code: 'record_watch_failed', message: 'Session timeline fold process exited (SIGABRT)' } }]);
      expect(opened[0]!.timeline.listenerCount()).toBe(0);
      service.unsubscribe('sub-1');
    });

    it('fails its reader when the record cannot be read again', async () => {
      const { opened, factory, statuses } = await openSession([new Error('EACCES')]);
      opened[0]!.onError(ended());
      await awaitFact('the reader is told', () => statuses.length > 0 || undefined);
      expect(statuses).toEqual([{ subscriptionId: 'sub-1', error: { code: 'record_watch_failed', message: 'EACCES' } }]);
      expect(factory).toHaveBeenCalledTimes(2);
    });

    it('a failure of the record itself still fails its reader, without reading again', async () => {
      const { opened, factory, statuses } = await openSession();
      opened[0]!.onError(new Error('EIO'));
      expect(statuses).toEqual([{ subscriptionId: 'sub-1', error: { code: 'record_watch_failed', message: 'EIO' } }]);
      expect(factory).toHaveBeenCalledTimes(1);
    });
  });

  it('单一目录之前绑在非原生连接上的会话:用户根优先,那条连接自己的配置根排最后兜底;原生会话不带它', async () => {
    const factory = vi.fn(async () => makeTimeline().timeline);
    service.setSessionTimelineFactory(factory);
    service.setConnectionConfigRootResolver((provider, id) => (provider === 'claude' && id !== 'native' ? `/conn/${id}/.claude` : null));
    const rootsOf = () => (factory.mock.calls.at(-1) as unknown as [{ place: { roots: string[] } }])[0].place.roots;

    state.rows = [row({ config: { type: 'acp', subscriptionConnectionId: 'conn-1' } })];
    await service.snapshot({ conversationId: 'conv-1' });
    // 搬家后新内容只长在用户根里;连接根里那份是搬家时的旧副本,只给搬失败的兜底。
    expect(rootsOf().at(-1)).toBe('/conn/conn-1/.claude/projects');
    expect(rootsOf().length).toBeGreaterThan(1);

    service.resetSessionTimelineService();
    state.rows = [row({ config: { type: 'acp', subscriptionConnectionId: 'native' } })];
    await service.snapshot({ conversationId: 'conv-1' });
    expect(rootsOf().some((root) => root.startsWith('/conn/'))).toBe(false);
  });

  it('还没启动过的外部 fork 没有自己的绑定:顺着 forkedFrom 用源会话那条连接的根;解析器抛错只退回默认根', async () => {
    const factory = vi.fn(async () => makeTimeline().timeline);
    service.setSessionTimelineFactory(factory);
    service.setConnectionConfigRootResolver((_provider, id) => `/conn/${id}/.claude`);
    const rootsOf = () => (factory.mock.calls.at(-1) as unknown as [{ place: { roots: string[] } }])[0].place.roots;
    state.rows = [
      row({ id: 'src', providerSessionId: 'sess-src', config: { type: 'acp', subscriptionConnectionId: 'conn-1' } }),
      row({ id: 'fork', providerSessionId: 'sess-fork', config: { type: 'pty', forkedFrom: { sessionId: 'src' } } }),
    ];
    await service.snapshot({ conversationId: 'fork' });
    expect(rootsOf().at(-1)).toBe('/conn/conn-1/.claude/projects');

    service.resetSessionTimelineService();
    service.setConnectionConfigRootResolver(() => { throw new Error('userData unavailable'); });
    await service.snapshot({ conversationId: 'fork' });
    expect(rootsOf().some((root) => root.startsWith('/conn/'))).toBe(false);
  });

  // Retargeted: ACP never-started sessions are now started by the delivery itself (session-life), not pre-started here.
  it('从没开起来的 ACP 会话:发消息直接投递(投递自己把它起来),❌ 先走「再试一次」;读选项不唤醒、报建时选的模型', async () => {
    startCalls.length = 0;
    state.deliverText.mockResolvedValue({ accepted: 'started' });
    state.rows = [row({ providerSessionId: null, config: { type: 'acp', initialQueue: [{ text: 'hi' }] } })];
    expect(await service.send({ conversationId: 'conv-1', text: '在吗' })).toEqual({ ok: true, value: { accepted: 'started', admission: 'accepted' } });
    expect(startCalls).toEqual([]);
    expect(state.deliverText).toHaveBeenCalledTimes(1);
    expect(state.deliverText.mock.calls[0]?.[1]).toMatchObject({ text: '在吗' });
    expect(await service.sessionOptions({ conversationId: 'conv-1' })).toEqual({
      ok: true,
      value: {
        mode: null, effort: null,
        model: { selected: 'platform:gpt-5', available: [{ id: 'platform:gpt-5', name: 'GPT-5' }] },
        modelMenu: { agentName: 'menu-of-conv-1', platformModels: [], ownCatalog: null, ownAuth: null },
      },
    });
    expect(startCalls).toEqual([]);
  });

  // #6693:手机的权限档胶囊照桌面那一份排 —— 宿主随选项给出这家声明的档位表;没声明的家不给,手机照它报的名字显示。
  it('读权限选项时附上宿主引擎名,没有模型菜单也给;权限档表只给声明过的家', async () => {
    const mode = { selected: 'default', available: [{ id: 'default', name: 'default' }, { id: 'yolo', name: 'yolo' }] };
    state.rows = [row({ provider: 'hermes', runtime: 'pty' })];
    state.readOptions.mockResolvedValueOnce({ mode, model: null, effort: null });
    expect(await service.sessionOptions({ conversationId: 'conv-1' })).toEqual({
      ok: true,
      value: { mode, model: null, effort: null, permissionAgentName: 'host-name-of-hermes', modeMap: { edit: { id: 'default' }, 'full-access': { id: 'yolo' } } },
    });

    state.rows = [row({ provider: 'gemini', runtime: 'pty' })];
    state.readOptions.mockResolvedValueOnce({ mode, model: null, effort: null });
    expect(await service.sessionOptions({ conversationId: 'conv-1' })).toEqual({
      ok: true,
      value: { mode, model: null, effort: null, permissionAgentName: 'host-name-of-gemini' },
    });
  });

  it('uses native review choices while keeping the live selection', async () => {
    const permissionOptions = { selected: 'review-native', available: [{ id: 'edit-native', name: 'Edit' }, { id: 'review-native', name: 'Review' }] };
    state.rows = [row({ provider: 'review-provider', runtime: 'pty', config: { permissionMode: 'ai-review' } })];
    state.readOptions.mockResolvedValueOnce({ mode: { selected: 'edit-native', available: [] }, model: null, effort: null });
    state.createModels.mockResolvedValueOnce({ ok: true, value: {
      harness: 'review-provider', transport: 'acp', models: [], selected: null,
      efforts: [], selectedEffort: null, harnessState: 'ready', harnessReason: null, guguReason: null, permissionOptions,
    } });

    const result = await service.sessionOptions({ conversationId: 'conv-1' });
    expect(state.createModels).toHaveBeenCalledExactlyOnceWith({ harness: 'review-provider', sessionView: 'general', model: 'platform:gpt-5' });
    expect(result).toMatchObject({ ok: true, value: {
      mode: { ...permissionOptions, selected: 'edit-native' }, permissionAgentName: 'host-name-of-review-provider',
      modeMap: { edit: { id: 'edit-native' }, 'ai-review': { id: 'review-native' } },
    } });
  });

  it('keeps the recorded selection and disables review when the permission catalog fails', async () => {
    state.rows = [row({ provider: 'review-provider', runtime: 'pty', config: { permissionMode: 'edit' } })];
    state.createModels.mockResolvedValueOnce({ ok: false, error: { code: 'create_models_failed', message: 'catalog unavailable' } });

    expect(await service.sessionOptions({ conversationId: 'conv-1' })).toMatchObject({ ok: true, value: {
      mode: { selected: 'edit-native', available: [
        { id: 'edit-native', name: 'edit-native' },
        { id: 'review-native', disabled: true, description: 'taskConfig.reviewOptionsUnreadable' },
      ] },
    } });
  });

  it('asks the already-live config for command advertisements only when the menu asks', async () => {
    state.rows = [row({ provider: 'gemini', runtime: 'pty' })];
    for (const variant of [undefined, true] as const) {
      state.readOptions.mockClear();
      await service.sessionOptions({ conversationId: 'conv-1', ...(variant ? { includeAdvertisedCommands: variant } : {}) } as import('@gugu/session-core/session-record/contract').SessionpageSessionOptionsRequest);
      expect(state.readOptions).toHaveBeenCalledExactlyOnceWith('conv-1', variant);
    }
  });

  // #980 打开会话、读会话选项都不叫醒 agent。
  // 判据能判假:把 sessionOptions 里「没在跑就报记录那一档」那一支删掉,第一条用例红(走到唤醒)。
  it('#980 开起来过、此刻没在跑:读选项 ❌ 唤醒,报记录里那一档模型、附模型菜单', async () => {
    state.rows = [row()];
    const result = await service.sessionOptions({ conversationId: 'conv-1' });
    expect(state.wake, '打开就把 agent 拉起来了').not.toHaveBeenCalled();
    expect(state.readOptions, '没在跑就没有活的那一份可读').not.toHaveBeenCalled();
    expect(result).toEqual({
      ok: true,
      value: {
        mode: null,
        effort: null,
        model: { selected: 'platform:gpt-5', available: [{ id: 'platform:gpt-5', name: 'GPT-5' }] },
        modelMenu: expect.objectContaining({ agentName: 'menu-of-conv-1' }),
      },
    });
  });

  it('读选项时运行时连不上、模型目录读不到 ⇒ 报 options_failed,❌ 给一份「没在跑」的选项充数', async () => {
    state.rows = [row()];
    state.acpLive = new Error('runtime socket closed');
    expect(await service.sessionOptions({ conversationId: 'conv-1' })).toEqual({
      ok: false, error: expect.objectContaining({ code: 'options_failed', message: 'runtime socket closed' }),
    });
    state.rows = [row({ providerSessionId: null })];
    expect(await service.sessionOptions({ conversationId: 'conv-1' })).toMatchObject({ ok: false });
    state.acpLive = false;
    state.catalog = new Error('catalog unreadable');
    try {
      expect(await service.sessionOptions({ conversationId: 'conv-1' })).toEqual({
        ok: false, error: expect.objectContaining({ code: 'options_failed', message: 'catalog unreadable' }),
      });
    } finally { state.catalog = null; }
  });

  it('#980 在跑:读活的那一份,同样不走唤醒', async () => {
    state.acpLive = true;
    const effort = { selected: 'high', available: [{ id: 'high', name: 'High' }] };
    state.readOptions.mockResolvedValueOnce({ mode: null, model: null, effort });
    expect(await service.sessionOptions({ conversationId: 'conv-1' })).toEqual({
      ok: true,
      value: { mode: null, model: null, effort },
    });
    expect(state.wake).not.toHaveBeenCalled();
  });

  it('#980 改一档是人点的:没在跑就这一刻起;从没开起来的 ❌ 起(唤醒不带第一句话)', async () => {
    state.wake.mockResolvedValueOnce(undefined);
    expect(await service.setSessionOptionValue({ conversationId: 'conv-1', dimension: 'effort', value: 'high' })).toMatchObject({ ok: true });
    expect(state.wake).toHaveBeenCalledWith('conv-1');

    state.wake.mockClear();
    state.rows = [row({ providerSessionId: null, config: { type: 'acp', initialQueue: [{ text: 'hi' }] } })];
    await service.setSessionOptionValue({ conversationId: 'conv-1', dimension: 'effort', value: 'high' });
    expect(state.wake).not.toHaveBeenCalled();
  });

  it('会话列表说清为什么没有记录、上次起它失败的原因码', async () => {
    startFailures.set('conv-2', 'platform_model_unreachable');
    state.rows = [
      row({ id: 'conv-1', provider: 'gemini' }),
      row({ id: 'conv-2', providerSessionId: null }),
      row({ id: 'conv-3' }),
    ];
    const { sessions } = await service.listSessions();
    expect(sessions.find((s) => s.conversationId === 'conv-1')).toMatchObject({ supported: false, recordState: 'harness-unsupported' });
    expect(sessions.find((s) => s.conversationId === 'conv-2')).toMatchObject({
      supported: false,
      recordState: 'not-started',
      startFailure: 'platform_model_unreachable',
    });
    expect(sessions.find((s) => s.conversationId === 'conv-3')).not.toHaveProperty('recordState');
  });

  it('reads a history image without opening or catching up the record', async () => {
    const { timeline } = makeTimeline();
    const image = { mimeType: 'image/png', data: 'aGVsbG8=' };
    timeline.readToolImage = vi.fn(async () => image);
    const catchUp = vi.spyOn(timeline, 'catchUp');
    const factory = vi.fn(async () => timeline);
    service.setSessionTimelineFactory(factory);
    const request = { conversationId: 'conv-1', itemId: 'screenshot', index: 0 };

    await expect(service.readToolImage(request)).resolves.toMatchObject({ ok: false, error: { code: 'timeline_unavailable' } });
    expect(factory).not.toHaveBeenCalled();
    await service.snapshot({ conversationId: 'conv-1' });
    catchUp.mockClear();

    await expect(service.readToolImage(request)).resolves.toEqual({ ok: true, value: image });
    expect(timeline.readToolImage).toHaveBeenCalledExactlyOnceWith('screenshot', 0);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(catchUp).not.toHaveBeenCalled();
  });

  it('同一条会话只开一份 timeline（两个端看同一个 epoch）', async () => {
    const factory = vi.fn(async () => makeTimeline().timeline);
    service.setSessionTimelineFactory(factory);
    await Promise.all([
      service.snapshot({ conversationId: 'conv-1' }),
      service.snapshot({ conversationId: 'conv-1' }),
      service.snapshot({ conversationId: 'conv-1' }),
    ]);
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('结算只成功一次：后答的一端拿到那条既有结算，provider 只被调一次', async () => {
    const { timeline } = makeTimeline();
    service.setSessionTimelineFactory(async () => timeline);
    const request = {
      conversationId: 'conv-1',
      itemId: 'req-1',
      optionId: 'allow-once',
      kind: 'permission' as const,
    };
    const first = await service.respond({ ...request, by: 'phone' });
    const second = await service.respond({ ...request, by: 'desktop' });

    expect(first).toMatchObject({
      ok: true,
      value: { accepted: true, settlement: { resolvedBy: 'phone' } },
    });
    // 抢跑失败走**正常应答**并带回那条权威结算 —— 端上要显示「已在 phone 回答」,
    // 而一个只有 message 的错误里没有这条信息。
    // ⚠️ 这条以前断言的是 `{ok:false, error:{code:'already_settled'}}`,而端上等的是
    //    另一个形状:两边各写各的,真机上一点审批就把渲染层打崩(2026-09-05 实测)。
    expect(second).toMatchObject({
      ok: true,
      value: { accepted: false, settlement: { resolvedBy: 'phone' } },
    });
    expect(state.deliverPermission).toHaveBeenCalledTimes(1);
  });

  it('a refusal with words: the refusal lands, then the note is queued and sent now, ending the turn so it opens the next', async () => {
    const { timeline } = makeTimeline();
    service.setSessionTimelineFactory(async () => timeline);
    state.deliverText.mockResolvedValue({ accepted: 'started' });
    const result = await service.respond({
      conversationId: 'conv-1', itemId: 'req-1', optionId: 'reject-once', kind: 'permission', by: 'desktop', note: '  use the staging db  ',
    });
    expect(result).toMatchObject({ ok: true, value: { accepted: true, settlement: { optionId: 'reject-once', note: 'use the staging db' } } });
    expect(state.deliverPermission).toHaveBeenCalledTimes(1);
    expect(state.deliverText).toHaveBeenCalledTimes(1);
    const sent = state.deliverText.mock.calls[0]?.[1];
    expect(sent).toMatchObject({ text: 'use the staging db' });
    expect(sent).not.toHaveProperty('steerIfBusy');
    expect(sendNow).toHaveBeenCalledWith('conv-1', sent?.clientMessageId, originalTurn);
    expect(state.deliverPermission.mock.invocationCallOrder[0]).toBeLessThan(state.deliverText.mock.invocationCallOrder[0]!);
    expect(state.deliverText.mock.invocationCallOrder[0]).toBeLessThan(sendNow.mock.invocationCallOrder[0]!);
  });

  it('投递失败时把结算放回去，并把 provider 的 code 原样带出来', async () => {
    const { timeline } = makeTimeline();
    service.setSessionTimelineFactory(async () => timeline);
    state.deliverPermission = vi.fn(async () => {
      throw new SessionWriteError('no_permission_channel', 'pty 腿没有权限回答通道');
    });
    const result = await service.respond({
      conversationId: 'conv-1',
      itemId: 'req-1',
      optionId: 'allow-once',
      kind: 'permission',
      by: 'phone',
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'no_permission_channel' } });
    // 放回去了 ⇒ 换一条通道还能再答一次，而不是永远显示「已答」。
    // ❌ 也不能是 cancelled：那会把一个还在等人答的审批显示成已了结。
    expect((await timeline.getSnapshot()).settlements).toMatchObject([
      { itemId: 'req-1', state: 'pending', resolvedBy: null },
    ]);
  });

  it('#6739 这条腿上没有结算口 ⇒ 抢之前就拒:不抢、不投,❌ 先推一条 resolved 再放回', async () => {
    const { timeline } = makeTimeline();
    const settle = vi.spyOn(timeline, 'settle');
    service.setSessionTimelineFactory(async () => timeline);
    state.permissionChannelError = vi.fn(() => new SessionWriteError('no_permission_channel', 'pty 腿没有权限回答通道'));
    const result = await service.respond({
      conversationId: 'conv-1',
      itemId: 'req-1',
      optionId: 'allow-once',
      kind: 'question',
      by: 'phone',
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'no_permission_channel' } });
    // 抢了就会推一条 resolved 出去 —— 老版本手机收到它就停在「已在手机端回答」。
    expect(settle).not.toHaveBeenCalled();
    expect(state.deliverPermission).not.toHaveBeenCalled();
  });

  describe('#6798 #7035 终端提问:取消键关选择器 + 回答当消息发回,卡片跟着记录走', () => {
    const questions = [{
      question: '去哪?',
      multiSelect: false,
      options: [{ optionId: '北京', name: '北京' }, { optionId: '上海', name: '上海' }],
    }];
    const asked: Settlement = {
      itemId: 'ask-1', kind: 'question', title: '去哪?', questions, askedAt: 1000,
      state: 'pending', optionId: null, resolvedBy: null, resolvedAt: null,
    };
    const answer = { conversationId: 'conv-1', itemId: 'ask-1', kind: 'question' as const, answers: [{ selected: ['北京'] }], by: 'phone' };
    const prepared = (text: string | null = '我在咕咕的提问卡里回答了…') => ({ cancel: { key: '\u001b', settleMs: 20, maxWaitMs: 2000 }, text });

    function setup(onCatchUp?: () => void) {
      state.rows = [row({ runtime: 'pty' })];
      const fake = makeTimeline(onCatchUp);
      fake.put(asked);
      service.setSessionTimelineFactory(async () => fake.timeline);
      state.prepareQuestion = vi.fn(() => prepared());
      return fake;
    }
    const settlementNow = async (fake: ReturnType<typeof makeTimeline>) => (await fake.timeline.getSnapshot()).settlements[0];

    it('能不能代答只在开时间线时判一次:终端腿 + 声明了的家才让提问带上题目', async () => {
      const factory = vi.fn(async (_input: { answerableQuestions?: boolean }) => makeTimeline().timeline);
      service.setSessionTimelineFactory(factory);
      state.rows = [row({ runtime: 'pty' }), row({ id: 'conv-2', runtime: 'acp' }), row({ id: 'conv-3', runtime: 'pty', provider: 'codex' })];
      for (const conversationId of ['conv-1', 'conv-2', 'conv-3']) await service.snapshot({ conversationId });
      expect(factory.mock.calls.map(([input]) => input.answerableQuestions)).toEqual([true, false, false]);
    });

    it('答上了:核对回答 → 认领 → 交给写侧(取消键、等关上、发回答)⇒ 受理', async () => {
      let catchUps = 0;
      setup(() => {
        catchUps += 1;
      });
      state.deliverQuestion = vi.fn(async (_target: unknown, _prepared: unknown, question: { askedAt: number; stillOpen: () => Promise<boolean> }) => {
        expect(question.askedAt).toBe(1000);
        expect(await question.stillOpen()).toBe(true);
        return { ok: true };
      });
      const result = await service.respond(answer);
      expect(state.prepareQuestion).toHaveBeenCalledWith(expect.anything(), questions, [{ selected: ['北京'] }]);
      expect(result).toMatchObject({ ok: true, value: { accepted: true, settlement: { state: 'resolved', resolvedBy: 'phone' } } });
      // 认领前追一次、写侧判一次(桩里只判一次)。
      expect(catchUps).toBe(2);
    });

    it('拒答:写侧拿到 decline,受理', async () => {
      setup();
      state.deliverQuestion = vi.fn(async () => ({ ok: true }));
      const result = await service.respond({ conversationId: 'conv-1', itemId: 'ask-1', kind: 'question', decline: true, by: 'phone' });
      expect(state.prepareQuestion).toHaveBeenCalledWith(expect.anything(), questions, 'decline');
      expect(result).toMatchObject({ ok: true, value: { accepted: true, settlement: { state: 'resolved', resolvedBy: 'phone' } } });
    });

    it('终端里已经答了、记录还没读进来:先追到文件尾,抢不到,一个键都不写', async () => {
      let caughtUp = false;
      const fake = setup(() => {
        if (!caughtUp) fake.record('ask-1');
        caughtUp = true;
      });
      const result = await service.respond(answer);
      expect(result).toMatchObject({ ok: true, value: { accepted: false, settlement: { state: 'resolved', resolvedBy: null, resultRecorded: true } } });
      expect(state.deliverQuestion).not.toHaveBeenCalled();
    });

    it('回答与题目对不上 ⇒ 不认领、不写,原因原样带出', async () => {
      const fake = setup();
      const settle = vi.spyOn(fake.timeline, 'settle');
      state.prepareQuestion = vi.fn(() => {
        throw new SessionWriteError('answer_invalid', '「广州」不是第 1 题的选项');
      });
      const result = await service.respond({ ...answer, answers: [{ selected: ['广州'] }] });
      expect(result).toMatchObject({ ok: false, error: { code: 'answer_invalid' } });
      expect(settle).not.toHaveBeenCalled();
      expect(state.deliverQuestion).not.toHaveBeenCalled();
    });

    it('一拍都没写就失败 ⇒ 放回 pending,可以重答', async () => {
      const fake = setup();
      state.deliverQuestion = vi.fn(async () => ({ ok: false, error: new SessionWriteError('session_not_live', 'x'), written: 0 }));
      const result = await service.respond(answer);
      expect(result).toMatchObject({ ok: false, error: { code: 'session_not_live' } });
      expect((await settlementNow(fake))).toMatchObject({ state: 'pending', resolvedBy: null });
    });

    it('取消键写进去之前选择器被终端那头交上了 ⇒ 这条已经不需要回答了', async () => {
      const fake = setup();
      state.deliverQuestion = vi.fn(async () => {
        fake.record('ask-1');
        return { ok: false, error: new SessionWriteError('question_closed', 'x'), written: 0 };
      });
      const result = await service.respond(answer);
      expect(result).toMatchObject({ ok: false, error: { code: 'question_closed' } });
      expect((await settlementNow(fake))).toMatchObject({ state: 'cancelled', resolvedBy: null, resultRecorded: true });
    });

    it('写了取消键、选择器还开着(终端不重画 / 记录迟迟没结果)⇒ 放回可答:再答只是再按一次取消键', async () => {
      for (const code of ['render_timeout', 'question_still_open']) {
        const fake = setup();
        state.deliverQuestion = vi.fn(async () => ({ ok: false, error: new SessionWriteError(code, 'x'), written: 1 }));
        const result = await service.respond(answer);
        expect(result).toMatchObject({ ok: false, error: { code } });
        expect((await settlementNow(fake))).toMatchObject({ state: 'pending', resolvedBy: null });
      }
    });

    it('选择器关了、回答没发出去 ⇒ 作废这条,原因带回(手机据此提示直接发消息)', async () => {
      const fake = setup();
      state.deliverQuestion = vi.fn(async () => {
        fake.record('ask-1');
        return { ok: false, error: new SessionWriteError('answer_not_delivered', 'x'), written: 1 };
      });
      const result = await service.respond(answer);
      expect(result).toMatchObject({ ok: false, error: { code: 'answer_not_delivered' } });
      expect((await settlementNow(fake))).toMatchObject({ state: 'cancelled', resultRecorded: true });
    });

    it('取消键写完没等到重画、终端那头已经交上了(竞态)⇒ 这条已经不需要回答了', async () => {
      const fake = setup();
      state.deliverQuestion = vi.fn(async () => {
        fake.record('ask-1');
        return { ok: false, error: new SessionWriteError('render_timeout', 'x'), written: 1 };
      });
      await service.respond(answer);
      expect((await settlementNow(fake))).toMatchObject({ state: 'cancelled', resultRecorded: true });
    });

    it('问出这道题的 agent 进程已经不在了(resume 过)⇒ 作废,❌ 放回可答', async () => {
      const fake = setup();
      state.deliverQuestion = vi.fn(async () => ({ ok: false, error: new SessionWriteError('question_gone', 'x'), written: 0 }));
      const result = await service.respond(answer);
      expect(result).toMatchObject({ ok: false, error: { code: 'question_gone' } });
      expect((await settlementNow(fake))).toMatchObject({ state: 'cancelled' });
    });

    it('结算不带题目(宿主判定答不了)⇒ 写侧的判据按「没有题目」拒,一个键都不写', async () => {
      const fake = setup();
      const { questions: _dropped, askedAt: _askedAt, ...unanswerable } = asked;
      fake.put(unanswerable);
      state.permissionChannelError = vi.fn(() => new SessionWriteError('no_permission_channel', 'x'));
      const result = await service.respond(answer);
      expect(state.permissionChannelError).toHaveBeenCalledWith(expect.anything(), 'question', undefined);
      expect(result).toMatchObject({ ok: false, error: { code: 'no_permission_channel' } });
      expect(state.prepareQuestion).not.toHaveBeenCalled();
      expect(state.deliverQuestion).not.toHaveBeenCalled();
    });
  });

  it('订阅：增量推给这条订阅，取消之后不再推', async () => {
    const { timeline, emit } = makeTimeline();
    service.setSessionTimelineFactory(async () => timeline);
    const events: unknown[] = [];
    const subscribed = await service.subscribe(
      { conversationId: 'conv-1', subscriptionId: 'sub-1', cursor: null },
      (event) => events.push(event)
    );
    expect(subscribed.ok).toBe(true);

    emit({ ok: true, batch: { from: 2, cursor: { epoch: 'e1', seq: 3 }, turns: [], removedTurnIds: [], settlements: [] } });
    expect(events).toEqual([
      {
        subscriptionId: 'sub-1',
        result: expect.objectContaining({ ok: true }),
      },
    ]);

    service.unsubscribe('sub-1');
    expect(timeline.listenerCount()).toBe(0);
    emit({ ok: true, batch: { from: 3, cursor: { epoch: 'e1', seq: 4 }, turns: [], removedTurnIds: [], settlements: [] } });
    expect(events).toHaveLength(1);
  });

  it('pushes publication failure and ACK as view-only batches without changing the record cursor or items', async () => {
    const { timeline } = makeTimeline();
    service.setSessionTimelineFactory(async () => timeline);
    const before = (await timeline.getSnapshot());
    const pushed: Array<{ result: TimelineAfterResult }> = [];
    await service.subscribe({ conversationId: 'conv-1', subscriptionId: 'publication-watch', cursor: null }, event => pushed.push(event));
    publicationChanged({ sessionId: 'another', failures: ['foreign'] });
    expect(pushed).toEqual([]);
    for (const failures of [['publication-one', 'input-one'], []]) {
      publicationChanged({ sessionId: 'conv-1', failures });
      expect(pushed.at(-1)?.result).toEqual({ ok: true, batch: { from: before.cursor.seq, cursor: before.cursor,
        turns: [], removedTurnIds: [], settlements: [], nativePublicationFailures: failures } });
    }
    expect((await timeline.getSnapshot())).toEqual(before);
    service.unsubscribe('publication-watch');
    expect(publicationListeners.size).toBe(0);
    publicationChanged({ sessionId: 'conv-1', failures: ['late'] });
    expect(pushed).toHaveLength(2);
  });

  it('keeps a publication notification contiguous when another listener emits it before this subscriber receives the advancing batch', async () => {
    const { createSessionRecordSource, createSessionTimeline } = await import('@gugu/session-core/session-record');
    const { applySnapshot, applyTimelineResult, emptyAgentWatchTimeline } = await import('../../../../../src/components/session-watch/agent-watch-store');
    const root = await mkdtemp(join(tmpdir(), 'publication-cursor-'));
    await writeFile(join(root, 'record.jsonl'), JSON.stringify({ type: 'user', uuid: 'q', parentUuid: null, sessionId: 'record',
      timestamp: '2026-10-31T00:00:00Z', message: { id: 'q', role: 'user', content: [{ type: 'text', text: 'hello' }] } }) + '\n');
    const timeline = await createSessionTimeline(createSessionRecordSource({ harness: 'claude', providerSessionId: 'record', roots: [root] }), { sessionId: 'conv-1' });
    const before = (await timeline.getSnapshot());
    let held = applySnapshot(emptyAgentWatchTimeline(), before);
    const pushed: TimelineAfterResult[] = [];
    const resets: unknown[] = [];
    const stopEarlier = timeline.subscribe(before.cursor, () => {
      publicationChanged({ sessionId: 'conv-1', failures: ['publication-one'] });
    });
    service.setSessionTimelineFactory(async () => timeline);
    try {
      await service.subscribe({ conversationId: 'conv-1', subscriptionId: 'publication-interleaved', cursor: before.cursor }, event => {
        pushed.push(event.result);
        held = applyTimelineResult(held, event.result);
        if (held.needsSnapshot) resets.push(held.needsSnapshot);
      });
      timeline.syncQueuedPrompts([{ id: 'q1', clientMessageId: 'c1', text: 'next' }]);
      expect(resets).toEqual([]);
      expect(pushed[0]).toMatchObject({ ok: true, batch: { from: before.cursor.seq, cursor: before.cursor, nativePublicationFailures: ['publication-one'] } });
      expect(held.queuedPrompts.map(prompt => prompt.id)).toEqual(['q1']);
      expect(held.cursor).toEqual(timeline.getCursor());
      publicationChanged({ sessionId: 'conv-1', failures: [] });
      expect(held.needsSnapshot).toBeNull();
      expect(held.nativePublicationFailures).toEqual([]);
      expect(held.queuedPrompts.map(prompt => prompt.id)).toEqual(['q1']);
    } finally {
      service.unsubscribe('publication-interleaved');
      stopEarlier();
      timeline.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('acknowledges a cached timeline as current only at the same epoch and sequence', async () => {
    const { timeline } = makeTimeline();
    service.setSessionTimelineFactory(async () => timeline);
    const subscribe = (cursor: RecordCursor) =>
      service.subscribe({ conversationId: 'conv-1', subscriptionId: 'sub-1', cursor }, vi.fn());
    const head = timeline.getCursor();
    expect(await subscribe(UNKNOWN)).toMatchObject({ ok: true, value: { current: false } });
    expect(await subscribe({ ...head, seq: head.seq + 1 })).toMatchObject({ ok: true, value: { current: false } });
    expect(await subscribe(head)).toMatchObject({ ok: true, value: { current: true } });
  });

  it('同一个 subscriptionId 再订阅会顶掉前一条,不留下双份监听', async () => {
    const { timeline } = makeTimeline();
    service.setSessionTimelineFactory(async () => timeline);
    const emit = vi.fn();
    await service.subscribe({ conversationId: 'conv-1', subscriptionId: 'sub-1', cursor: null }, emit);
    await service.subscribe({ conversationId: 'conv-1', subscriptionId: 'sub-1', cursor: null }, emit);
    expect(timeline.listenerCount()).toBe(1);
    service.unsubscribeAll();
    expect(timeline.listenerCount()).toBe(0);
  });

  it('keeps an ACP session on its timeline when its row names another agent session: its journal names the records', async () => {
    let opens = 0;
    const { timeline } = makeTimeline();
    service.setSessionTimelineFactory(async ({ locator, place }) => {
      expect(locator).toBeNull();
      expect(place?.harness).toBe('claude');
      opens += 1;
      return timeline;
    });
    await service.subscribe({ conversationId: 'conv-1', subscriptionId: 'sub-1', cursor: null }, () => {});
    const { sessionChangedChannel } = await import('@shared/core/sessions/sessionEvents');
    state.rows = [row({ providerSessionId: 'sess-2' })];
    broadcast(sessionChangedChannel.name, { sessionId: 'conv-1', changes: { providerSessionId: 'sess-2' } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await service.snapshot({ conversationId: 'conv-1' })).toMatchObject({ ok: true });
    expect(opens).toBe(1);
    expect(timeline.disposed).toBe(0);
    expect(timeline.listenerCount()).toBe(1);
    service.unsubscribe('sub-1');
  });

  it('keeps a held reader of a restarted session receiving: its timeline closed under it, it follows the next one', async () => {
    const opened: Array<ReturnType<typeof makeTimeline>> = [];
    service.setSessionTimelineFactory(async () => {
      const fake = makeTimeline();
      opened.push(fake);
      return fake.timeline;
    });
    state.rows = [row({ runtime: 'acp' })];
    const events: Array<{ result: TimelineAfterResult }> = [];
    await service.subscribe({ conversationId: 'conv-1', subscriptionId: 'sub-1', cursor: null }, (event) => events.push(event as never));
    const { closeEntry } = await import('./timeline-entries');
    const { sessionChangedChannel } = await import('@shared/core/sessions/sessionEvents');

    // `restartSession`: the open timeline closed while the reader holds it, then the row changed (here it names the next
    // run already; a row naming none opens on its journal, which this file's journal never has).
    await closeEntry('conv-1');
    expect(opened[0]!.timeline.disposed).toBe(1);
    state.rows = [row({ runtime: 'acp', providerSessionId: 'sess-2' })];
    broadcast(sessionChangedChannel.name, { sessionId: 'conv-1', changes: { providerSessionState: null, providerSessionId: 'sess-2' } });
    await awaitFact('reader on the next timeline', () => opened[1]?.timeline.listenerCount() === 1 || undefined);

    opened[1]!.emit({ ok: true, batch: { from: 0, cursor: { epoch: 'e2', seq: 1 }, turns: [], removedTurnIds: [], settlements: [] } });
    expect(events.at(-1)?.result).toMatchObject({ ok: true });
    service.unsubscribe('sub-1');
    expect(opened[1]!.timeline.listenerCount()).toBe(0);
  });

  it('follows a pty session onto the record a model switch forked it to', async () => {
    const opened = new Map<string, ReturnType<typeof makeTimeline>>();
    service.setSessionTimelineFactory(async ({ locator }) => {
      const fake = makeTimeline();
      opened.set(locator!.providerSessionId, fake);
      return fake.timeline;
    });
    state.rows = [row({ runtime: 'pty' })];
    const events: Array<{ result: TimelineAfterResult }> = [];
    await service.subscribe({ conversationId: 'conv-1', subscriptionId: 'sub-1', cursor: null }, (event) => events.push(event as never));
    const { sessionChangedChannel } = await import('@shared/core/sessions/sessionEvents');

    // A change that keeps the record keeps the timeline.
    broadcast(sessionChangedChannel.name, { sessionId: 'conv-1', changes: { title: 'renamed' } });
    await Promise.resolve();
    expect([...opened.keys()]).toEqual(['sess-1']);

    state.rows = [row({ runtime: 'pty', providerSessionId: 'sess-2' })];
    broadcast(sessionChangedChannel.name, { sessionId: 'conv-1', changes: { providerSessionId: 'sess-2' } });
    await awaitFact('moved record attached', () => opened.get('sess-2')?.timeline.listenerCount() === 1 || undefined);
    const old = opened.get('sess-1')!.timeline;
    expect(old.listenerCount()).toBe(0);
    expect(old.disposed).toBe(1);

    // The next turn lands in the new record and reaches the viewer.
    opened.get('sess-2')!.emit({ ok: true, batch: { from: 0, cursor: { epoch: 'e1', seq: 1 }, turns: [], removedTurnIds: [], settlements: [] } });
    expect(events.at(-1)?.result).toMatchObject({ ok: true });
    // Any reader after the switch gets the new record too, not the cached old one.
    expect(await service.snapshot({ conversationId: 'conv-1' })).toMatchObject({ ok: true });
    expect(opened.size).toBe(2);
    service.unsubscribe('sub-1');
    expect(opened.get('sess-2')!.timeline.listenerCount()).toBe(0);
  });

  it('a read once lets go of the timeline it opened as it returns, and leaves one a viewer keeps', async () => {
    let opens = 0;
    const { timeline } = makeTimeline();
    service.setSessionTimelineFactory(async () => { opens += 1; return timeline; });
    // A batch of previews: each opens the session for one read, and nobody reads it after.
    expect(await service.snapshot({ conversationId: 'conv-1', once: true })).toMatchObject({ ok: true });
    expect(timeline.disposed).toBe(1);
    // A viewer's read keeps it for the idle minute; a read once of it then leaves it to the viewer.
    expect(await service.snapshot({ conversationId: 'conv-1' })).toMatchObject({ ok: true });
    expect(await service.snapshot({ conversationId: 'conv-1', once: true })).toMatchObject({ ok: true });
    expect(opens).toBe(2);
    expect(timeline.disposed).toBe(1);
  });

  it('a read once held across a reset leaves the entry opened after the reset, and disposes nothing twice', async () => {
    let opens = 0;
    const made: Array<ReturnType<typeof makeTimeline>['timeline']> = [];
    const gate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    service.setSessionTimelineFactory(async () => {
      opens += 1;
      const { timeline } = makeTimeline();
      if (opens === 1) {
        const base = timeline.getSnapshot.bind(timeline);
        timeline.getSnapshot = async (...args: Parameters<typeof base>) => { entered.resolve(); await gate.promise; return base(...args); };
      }
      made.push(timeline);
      return timeline;
    });
    // A preview reads the session once; its read is still on its way when the service resets (account switch, sign-out).
    const first = service.snapshot({ conversationId: 'conv-1', once: true });
    await entered.promise;
    service.resetSessionTimelineService();
    // A viewer opens it again after the reset: a new entry, kept for the idle minute.
    expect(await service.snapshot({ conversationId: 'conv-1' })).toMatchObject({ ok: true });
    gate.resolve();
    await first;
    // The viewer reads again from the entry it opened.
    expect(await service.snapshot({ conversationId: 'conv-1' })).toMatchObject({ ok: true });
    expect(opens).toBe(2);
    expect(made.map((timeline) => timeline.disposed)).toEqual([1, 0]);
  });

  it('a read held across a reset does not dispose its timeline again when it lets go', async () => {
    vi.useFakeTimers();
    try {
      const { timeline } = makeTimeline();
      const gate = Promise.withResolvers<void>();
      const entered = Promise.withResolvers<void>();
      const base = timeline.getSnapshot.bind(timeline);
      timeline.getSnapshot = async (...args: Parameters<typeof base>) => { entered.resolve(); await gate.promise; return base(...args); };
      service.setSessionTimelineFactory(async () => timeline);
      const reading = service.snapshot({ conversationId: 'conv-1' });
      await entered.promise;
      service.resetSessionTimelineService();
      expect(timeline.disposed).toBe(1);
      gate.resolve();
      await reading;
      // Its idle minute would have disposed it a second time.
      await vi.advanceTimersByTimeAsync(61_000);
      expect(timeline.disposed).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the timeline of a session whose row names its record file, as every reader asks for it again', async () => {
    let opens = 0;
    const { timeline } = makeTimeline();
    service.setSessionTimelineFactory(async () => { opens += 1; return timeline; });
    // An imported Claude session: its row names the file it was imported from; the locator names none.
    state.rows = [row({ providerSessionId: 'sess-1', config: { type: 'acp', nativeRecord: { providerSessionId: 'sess-1', path: '/home/me/.claude/projects/-work/sess-1.jsonl' } } })];
    expect(await service.snapshot({ conversationId: 'conv-1' })).toMatchObject({ ok: true });
    await service.subscribe({ conversationId: 'conv-1', subscriptionId: 'sub-1', cursor: null }, () => {});
    expect(await service.snapshot({ conversationId: 'conv-1' })).toMatchObject({ ok: true });
    expect(opens).toBe(1);
    expect(timeline.disposed).toBe(0);
    service.unsubscribe('sub-1');
  });

  // A running turn is the runtime's, not the record's: the host's one read must not be taken before the runtime says it.
  const running = { id: 'turn-running', seq: 1, initiator: 'user', items: [] } as unknown as import('@gugu/session-core/acp/client').TranscriptTurn;
  function liveTimeline() {
    const made = makeTimeline();
    let active: typeof running | null = null;
    const base = made.timeline.getSnapshot.bind(made.timeline);
    made.timeline.syncActiveTurn = (turn) => { active = turn; };
    made.timeline.getSnapshot = async () => ({ ...await base(), turns: active ? [active] : [] });
    state.rows = [row({ runtime: 'acp' })];
    state.liveReadHeld = true;
    service.setSessionTimelineFactory(async () => made.timeline);
    return made.timeline;
  }

  it('the newest turns of a timeline opened just now include the running one: they wait for the live runtime\'s first reading', async () => {
    const timeline = liveTimeline();
    let read: unknown;
    const reading = readNewestTurns('conv-1', { limit: 3, liveWaitMs: 60_000 }).then((result) => { read = result; });
    await awaitFact('the live watch began', () => state.readLive ?? undefined);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(read, 'not read before the runtime answers').toBeUndefined();
    state.emitPending!([], [], null, [], running);
    state.readLive!();
    await reading;
    expect(read).toEqual({ ok: true, value: [running] });
    expect(timeline.disposed, 'opened for this read alone').toBe(1);
  });

  it('a runtime that never answers does not hold the read of the newest turns: what the record has is read', async () => {
    const timeline = liveTimeline();
    expect(await readNewestTurns('conv-1', { limit: 3, liveWaitMs: 20 })).toEqual({ ok: true, value: [] });
    expect(log.warn).toHaveBeenCalledWith('sessionTimeline: the live runtime has not answered; reading what the record holds', expect.objectContaining({ conversationId: 'conv-1' }));
    expect(timeline.disposed).toBe(1);
  });

  it('a subscriber of a session not started yet gets its timeline the moment the session gets its agent session, with no record wait', async () => {
    const opened = new Map<string, ReturnType<typeof makeTimeline>>();
    service.setSessionTimelineFactory(async ({ locator, place }) => {
      expect(locator).toBeNull();
      const fake = makeTimeline();
      opened.set(place?.harness === 'codex' ? 'thread-1' : 'unplaced', fake);
      return fake.timeline;
    });
    state.rows = [row({ provider: 'codex', providerSessionId: null, config: { type: 'acp', initialQueue: [{ text: 'hi' }] } })];
    const events: Array<{ result: TimelineAfterResult }> = [];
    const statuses: unknown[] = [];
    expect(await service.subscribe({ conversationId: 'conv-1', subscriptionId: 'sub-1', cursor: UNKNOWN },
      (event) => events.push(event as never), (status) => statuses.push(status))).toMatchObject({ ok: true });
    // Subscribed at once, to the stand-in: the first push is its snapshot, the first message.
    expect(events).toHaveLength(1);
    expect(events[0]!.result).toMatchObject({ ok: false, snapshot: { turns: [{ items: [{ role: 'user', text: 'hi' }] }] } });
    expect(opened.size).toBe(0);

    const { sessionChangedChannel } = await import('@shared/core/sessions/sessionEvents');
    state.rows = [row({ provider: 'codex', providerSessionId: 'thread-1', config: { type: 'acp', firstUtterance: 'hi' } })];
    broadcast(sessionChangedChannel.name, { sessionId: 'conv-1', changes: { providerSessionId: 'thread-1' } });
    await awaitFact('the real timeline attached', () => opened.get('thread-1')?.timeline.listenerCount() === 1 || undefined);
    // No clock ran and nothing was reported as failed or waiting in between.
    expect(statuses).toEqual([]);
    opened.get('thread-1')!.emit({ ok: true, batch: { from: 0, cursor: { epoch: 'e1', seq: 1 }, turns: [], removedTurnIds: [], settlements: [] } });
    expect(events.at(-1)?.result).toMatchObject({ ok: true });
    service.unsubscribe('sub-1');
    expect(opened.get('thread-1')!.timeline.listenerCount()).toBe(0);
  });

  it('a session whose agent keeps no record gugu reads is read from its journal the moment its first turn runs', async () => {
    // Antigravity: gugu's journal is its record, and the first turn reaches the journal only when it ends.
    const opened: Array<ReturnType<typeof makeTimeline>> = [];
    service.setSessionTimelineFactory(async ({ locator, journal }) => {
      expect(locator).toBeNull();
      expect(journal?.providerSessionId).toBe('conv-1');
      const fake = makeTimeline();
      opened.push(fake);
      return fake.timeline;
    });
    state.rows = [row({ provider: 'antigravity', providerSessionId: 'agy-1', agentStatus: 'idle', config: { type: 'acp', firstUtterance: 'hi' } })];
    const events: Array<{ result: TimelineAfterResult }> = [];
    expect(await service.subscribe({ conversationId: 'conv-1', subscriptionId: 'sub-1', cursor: UNKNOWN },
      (event) => events.push(event as never))).toMatchObject({ ok: true });
    // Nothing ran yet: the stand-in says the first message.
    expect(events[0]!.result).toMatchObject({ ok: false, snapshot: { turns: [{ items: [{ role: 'user', text: 'hi' }] }] } });
    expect(opened).toHaveLength(0);

    const { sessionChangedChannel } = await import('@shared/core/sessions/sessionEvents');
    state.rows = [row({ provider: 'antigravity', providerSessionId: 'agy-1', agentStatus: 'working', config: { type: 'acp', firstUtterance: 'hi' } })];
    broadcast(sessionChangedChannel.name, { sessionId: 'conv-1', changes: { lastInteractedAt: '2026-12-07T05:45:00Z' } });
    // The running turn is drawn from the journal's timeline, which takes the live turn; a stand-in takes none.
    await awaitFact('the journal timeline attached', () => opened[0]?.timeline.listenerCount() === 1 || undefined);
    service.unsubscribe('sub-1');
  });

  it('an ACP session opens on its journal while its turn runs, though its agent keeps a record gugu reads', async () => {
    const inputs: Array<{ locator: unknown; journalPrimary?: boolean }> = [];
    service.setSessionTimelineFactory(async ({ locator, journal, journalPrimary }) => {
      expect(journal?.providerSessionId).toBe('conv-1');
      inputs.push({ locator, journalPrimary });
      return makeTimeline().timeline;
    });
    state.rows = [row({ provider: 'claude', providerSessionId: null, agentStatus: 'working', config: { type: 'acp', firstUtterance: 'hi' } })];
    expect(await service.subscribe({ conversationId: 'conv-1', subscriptionId: 'sub-1', cursor: UNKNOWN }, () => undefined)).toMatchObject({ ok: true });
    await awaitFact('the journal timeline opened', () => inputs.length > 0 || undefined);
    expect(inputs).toEqual([{ locator: null, journalPrimary: true }]);
    service.unsubscribe('sub-1');
  });

  describe('a record its agent has not written yet (@@@record-arrival)', () => {
    // The factory finds no record (as Claude Code's, written after the first prompt) until the file is there; the wait
    // watches the very file the harness reported (`nativeRecord`), on the real file system. A pty session's: an ACP
    // session opens on its journal, which names its records as they come (`fold.ts`).
    const notWrittenYet = async ({ reported = true, runtime = 'pty' } = {}) => {
      const dir = await mkdtemp(join(tmpdir(), 'gugu-record-arrival-service-'));
      const file = join(dir, 'sess-1.jsonl');
      const opened: string[] = [];
      service.setSessionTimelineFactory(async ({ locator, place }) => {
        if (!existsSync(file)) throw new SessionRecordNotFoundError('no record yet', [file]);
        opened.push(locator?.providerSessionId ?? `${place?.harness} place`);
        return makeTimeline().timeline;
      });
      state.rows = [row({ runtime, providerSessionId: 'sess-1', config: { type: 'acp', firstUtterance: 'hi',
        ...(reported ? { nativeRecord: { providerSessionId: 'sess-1', path: file } } : {}) } })];
      const events: Array<{ result: TimelineAfterResult }> = [];
      const statuses: Array<{ error?: { code: string } }> = [];
      expect(await service.subscribe({ conversationId: 'conv-1', subscriptionId: 'sub-1', cursor: UNKNOWN },
        (event) => events.push(event as never), (status) => statuses.push(status as never))).toMatchObject({ ok: true });
      return { dir, file, opened, events, statuses };
    };
    const userTexts = (result: TimelineAfterResult) => (result.ok ? result.batch.turns : result.snapshot.turns)
      .flatMap((turn) => turn.items.filter((item) => item.kind === 'message' && item.role === 'user').map((item) => (item as { text: string }).text));

    it('a reader gets the stand-in, and the subscription follows the record the moment it is written, with no clock', async () => {
      const { dir, file, opened, events, statuses } = await notWrittenYet();
      expect(userTexts(events.at(-1)!.result), 'the stand-in says the first message').toEqual(['hi']);
      expect(await service.snapshot({ conversationId: 'conv-1' }), 'a read is the stand-in too, not record_not_found')
        .toMatchObject({ ok: true, value: { cursor: { epoch: 'stand-in:conv-1' } } });
      await writeFile(file, '{"type":"queue-operation"}\n');
      await awaitFact('the subscription followed the record', () => opened.length > 0 || undefined);
      expect(opened).toEqual(['sess-1']);
      expect(statuses).toEqual([]);
      service.unsubscribe('sub-1');
      await rm(dir, { recursive: true, force: true });
    });

    it('the first message leaving its pending row before the record is written keeps the stand-in held: no finished turn is drawn in between', async () => {
      // The pending row draws the first message with the turn's progress; a stand-in made now would say it as a finished
      // turn and the page would take the row over to that (only the agent's name left until the record lands).
      state.lifePending = ['conv-1:creation:0'];
      const { dir, file, opened, events } = await notWrittenYet({ runtime: 'acp' });
      expect(userTexts(events.at(-1)!.result), 'the pending row draws it, not the stand-in').toEqual([]);
      const pushed = events.length;
      const { sessionLifeViewChannel } = await import('@shared/core/sessions/sessionEvents');
      state.lifePending = [];
      broadcast(sessionLifeViewChannel.name, { sessionId: 'conv-1' });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(events.length, 'no stand-in made now reaches the page').toBe(pushed);
      await writeFile(file, '{"type":"queue-operation"}\n');
      await awaitFact('the subscription followed the record', () => opened.length > 0 || undefined);
      service.unsubscribe('sub-1');
      await rm(dir, { recursive: true, force: true });
    });

    it("following the written record waits for the live runtime's first reading: the page is never told no turn is running", async () => {
      // A real build (two takes): attached at once, the record's first push came 1–17 ms before the runtime's reading,
      // with no running turn in it; the page drew a frame with the turn's progress gone.
      state.liveReadHeld = true;
      const { dir, file, events } = await notWrittenYet({ runtime: 'acp' });
      const record = makeTimeline();
      service.setSessionTimelineFactory(async () => {
        if (!existsSync(file)) throw new SessionRecordNotFoundError('no record yet', [file]);
        return record.timeline;
      });
      const pushed = events.length;
      state.readLive = null;
      await writeFile(file, '{"type":"queue-operation"}\n');
      await awaitFact('the record opened and its live watch began', () => state.readLive ?? undefined);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(record.timeline.listenerCount(), 'not attached before the reading').toBe(0);
      expect(events.length, 'the stand-in stays what the page shows').toBe(pushed);
      state.readLive!();
      await awaitFact('attached once the reading is in', () => record.timeline.listenerCount() === 1 || undefined);
      service.unsubscribe('sub-1');
      await rm(dir, { recursive: true, force: true });
    });

    it('a harness that reported no record path opens no watch: the session row changing is what the viewer follows', async () => {
      const { dir, file, opened, statuses } = await notWrittenYet({ reported: false });
      const { openRecordWatches } = await import('./record-arrival');
      expect(openRecordWatches()).toBe(0);
      await writeFile(file, '{"type":"queue-operation"}\n');
      const { sessionChangedChannel } = await import('@shared/core/sessions/sessionEvents');
      broadcast(sessionChangedChannel.name, { sessionId: 'conv-1', changes: { nativeLastMessage: true } });
      await awaitFact('the subscription followed the record', () => opened.length > 0 || undefined);
      expect(statuses).toEqual([]);
      service.unsubscribe('sub-1');
      await rm(dir, { recursive: true, force: true });
    });

    it('its session stopping before the record is written ends the wait and tells the viewer the record is not there', async () => {
      const { dir, statuses } = await notWrittenYet();
      const { sessionLifeViewChannel } = await import('@shared/core/sessions/sessionEvents');
      state.lifeKind = 'dormant';
      broadcast(sessionLifeViewChannel.name, { sessionId: 'conv-1' });
      await awaitFact('the viewer heard it', () => statuses.length > 0 || undefined);
      expect(statuses[0]).toMatchObject({ error: { code: 'record_not_found' } });
      await rm(dir, { recursive: true, force: true });
    });
  });

  describe('a Codex record read as any other: a snapshot, then a subscription from its cursor', () => {
    // The reader does not subscribe first or wait for a first push for one harness: these go through the real Codex
    // source and a real timeline, on the real file system. A pty session's: its row names its record.
    const THREAD = '019ed98a-a0ce-7f63-a9aa-04e0760a80c2';
    const rollout = new URL('../../../../../../../packages/session-core/src/session-record/__fixtures__/codex-rollout.jsonl', import.meta.url);
    const codex = async () => {
      const root = await mkdtemp(join(tmpdir(), 'gugu-codex-snapshot-first-'));
      const { createSessionRecordSource, createSessionTimeline } = await import('@gugu/session-core/session-record');
      // The stores the desktop knows of: `known`. A record reported elsewhere is read where it was reported.
      // A store is a `sessions` directory, as the desktop passes it: the source watches its date directories, and a
      // root above `sessions` would leave the rollout's directory unwatched and the push up to the timing of one event.
      const known = join(root, 'known', 'sessions');
      service.setSessionTimelineFactory(async ({ locator, onError }) =>
        createSessionTimeline(createSessionRecordSource({ ...locator!, roots: [known] }), { sessionId: 'conv-1', onError }));
      const file = (store: string) => join(root, store, 'sessions', '2026', '06', '18', `rollout-2026-06-18T07-03-21-${THREAD}.jsonl`);
      const write = async (store: string) => {
        await mkdir(join(file(store), '..'), { recursive: true });
        await writeFile(file(store), await readFile(rollout));
      };
      const events: TimelineAfterResult[] = [];
      const statuses: unknown[] = [];
      const read = async () => {
        const first = await service.snapshot({ conversationId: 'conv-1' });
        if (!first.ok) throw new Error(`${first.error.code}: ${first.error.message}`);
        expect(await service.subscribe({ conversationId: 'conv-1', subscriptionId: 'sub-1', cursor: first.value.cursor },
          (event) => events.push(event.result), (status) => statuses.push(status))).toMatchObject({ ok: true });
        return first.value;
      };
      const turnsNow = async () => {
        const now = await service.snapshot({ conversationId: 'conv-1', limit: 1_000 });
        return now.ok ? now.value.turns.map((turn) => turn.id) : [];
      };
      const done = async () => {
        service.unsubscribe('sub-1');
        service.resetSessionTimelineService();
        await rm(root, { recursive: true, force: true });
      };
      return { file, write, events, statuses, read, turnsNow, done };
    };

    it('a new session whose rollout is not written yet: the snapshot is the empty timeline, and the record arrives as batches after its cursor', { timeout: 30_000 }, async ({ onTestFinished, signal }) => {
      const { write, events, statuses, read, turnsNow, done } = await codex();
      onTestFinished(done, 10_000);
      state.rows = [row({ runtime: 'pty', provider: 'codex', providerSessionId: THREAD })];
      const first = await read();
      expect(first.turns).toEqual([]);
      expect(first.cursor.epoch.startsWith('stand-in:'), 'the timeline itself, not a stand-in').toBe(false);
      expect(events, 'nothing came after the cursor yet').toEqual([]);

      await write('known');
      // A stranded subscription must fail this case, not wait for the job or poll into the next case.
      await awaitFact('the record was pushed', async () => {
        signal.throwIfAborted();
        return ((await turnsNow()).length > 0 && events.length > 0) || undefined;
      });
      // Every push continues the snapshot: same epoch, no reset, and together they name every turn the host now holds.
      expect(events.every((result) => result.ok && result.batch.cursor.epoch === first.cursor.epoch)).toBe(true);
      const pushed = new Set(events.flatMap((result) => (result.ok ? result.batch.turns.map((turn) => turn.id) : [])));
      expect([...pushed].sort()).toEqual((await turnsNow()).sort());
      expect(statuses).toEqual([]);
    });

    it('an old session whose rollout is in a store the desktop does not know: the subscription follows the location its agent reports on resume', async () => {
      const { file, write, events, statuses, read, turnsNow, done } = await codex();
      await write('elsewhere');
      state.rows = [row({ runtime: 'pty', provider: 'codex', providerSessionId: THREAD })];
      const first = await read();
      expect(first.turns, 'not found in the stores it knows').toEqual([]);

      const { sessionChangedChannel } = await import('@shared/core/sessions/sessionEvents');
      state.rows = [row({ runtime: 'pty', provider: 'codex', providerSessionId: THREAD, config: { nativeRecord: { providerSessionId: THREAD, path: file('elsewhere') } } })];
      broadcast(sessionChangedChannel.name, { sessionId: 'conv-1', changes: { nativeRecordPath: true } });
      await awaitFact('the reported record was pushed', () => events.some((result) => !result.ok && result.snapshot.turns.length > 0) || undefined);
      // The record is another timeline: it comes as a reset with its whole snapshot, which the reader swaps in.
      const reset = events.find((result) => !result.ok)!;
      expect(!reset.ok && reset.snapshot.cursor.epoch).not.toBe(first.cursor.epoch);
      expect((await turnsNow()).length).toBeGreaterThan(0);
      expect(statuses).toEqual([]);
      await done();
    });
  });

  it('send 把写侧的失败 code 原样带出来', async () => {
    state.deliverText = vi.fn(async () => {
      throw new SessionWriteError('session_not_live', '这条终端会话此刻没有活着的 PTY');
    });
    expect(await service.send({ conversationId: 'conv-1', text: '你好' })).toMatchObject({
      ok: false,
      error: { code: 'session_not_live', admission: 'uncertain' },
    });
    expect(await service.send({ conversationId: 'missing', text: '你好' })).toMatchObject({
      ok: false,
      error: { code: 'session_not_found', admission: 'rejected' },
    });
  });

  it('queues attachment-only side-chat input and confirms a replay without dispatching it twice', async () => {
    const forkId = 'fork-input';
    openRuntimeFork({ forkId, parentId: 'conv-1', forkFromProviderSessionId: 'sess-1' });
    try {
      const input = { conversationId: forkId, clientMessageId: 'fork-message', text: ' ', steerIfBusy: true,
        attachments: [{ type: 'attachment', id: 'image-1', mimeType: 'image/png' }] } satisfies Parameters<typeof service.send>[0];
      const fence = vi.fn();
      const accepted = { ok: true, value: { accepted: 'queued', admission: 'accepted', clientMessageId: 'fork-message' } };
      expect(await service.send(input, fence)).toEqual(accepted);
      expect(fence).toHaveBeenCalledTimes(2);
      expect(state.forkEnqueue).toHaveBeenCalledExactlyOnceWith({ sessionId: forkId, messageId: 'fork-message', text: '', kind: 'ordinary',
        delivery: { queue: true, origin: 'manual', steerIfBusy: true, attachments: input.attachments } });
      expect(await service.send(input)).toEqual(accepted);
      expect(await service.send({ ...input, text: 'different' })).toMatchObject({ ok: false, error: { code: 'input_conflict', admission: 'uncertain' } });
      expect(state.forkEnqueue).toHaveBeenCalledTimes(1);
      expect(state.deliverText).not.toHaveBeenCalled();
    } finally {
      forkStore.remove(forkId);
    }
  });

  it('returns the side-chat queue refusal with its admission and diagnostic code', async () => {
    const forkId = 'fork-refusal';
    openRuntimeFork({ forkId, parentId: 'conv-1', forkFromProviderSessionId: 'sess-1' });
    state.forkEnqueue.mockImplementationOnce(() => { throw new SessionInputAdmissionError('queue full', 'rejected', 'queue_full'); });
    try {
      expect(await service.send({ conversationId: forkId, text: 'hello' })).toEqual({ ok: false, error: {
        code: 'queue_full', message: 'queue full', admission: 'rejected',
      } });
      expect(state.deliverText).not.toHaveBeenCalled();
    } finally {
      forkStore.remove(forkId);
    }
  });

  it('reports admission from the refusing boundary, never from a diagnostic code', async () => {
    expect(await service.send({ conversationId: 'conv-1', text: 'hello', clientMessageId: 'input', attachments: [{}] as never })).toMatchObject({ ok: false,
      error: { code: 'invalid_request', admission: 'rejected' } });
    for (const admission of ['rejected', 'uncertain'] as const) {
      state.deliverText = vi.fn(async () => { throw new SessionWriteError('identical-code', 'identical reason', admission); });
      expect(await service.send({ conversationId: 'conv-1', text: 'hello', clientMessageId: 'input' })).toMatchObject({ ok: false,
        error: { code: 'identical-code', admission } });
    }
    // An arbitrary failure may occur after a durable insert; neither its code nor its words prove rejection.
    state.deliverText = vi.fn(async () => { throw Object.assign(new Error('permission denied'), { code: 'not_granted' }); });
    expect(await service.send({ conversationId: 'conv-1', text: 'hello', clientMessageId: 'input' })).toMatchObject({ ok: false, error: { admission: 'uncertain' } });
    state.deliverText = vi.fn(async () => ({ accepted: 'queued' as const }));
    expect(await service.send({ conversationId: 'conv-1', text: 'hello', clientMessageId: 'input' })).toMatchObject({ ok: true,
      value: { admission: 'accepted', clientMessageId: 'input' } });
  });

  it.each(['ordinary-message', 'session-direct'])('confirms prior %s custody after a lost ACK instead of refusing an already owned input', async kind => {
    state.rows[0]!.session.provider = '';
    state.acceptedMessage.mockReturnValue({ id: 'input', sessionId: 'conv-1', sender: 'user', content: 'hello', metadata: JSON.stringify({ kind }) });
    expect(await service.send({ conversationId: 'conv-1', text: 'hello', clientMessageId: 'input' })).toMatchObject({ ok: true, value: { admission: 'accepted', clientMessageId: 'input' } });
    expect(state.deliverText).not.toHaveBeenCalled();
    expect(await service.send({ conversationId: 'conv-1', text: 'changed text', clientMessageId: 'input' })).toMatchObject({ ok: false, error: { admission: 'uncertain' } });
    state.acceptedMessage.mockReturnValue(undefined);
    expect(await service.send({ conversationId: 'conv-1', text: 'hello', clientMessageId: 'input' })).toMatchObject({ ok: false, error: { admission: 'rejected' } });
  });

  it('does not infer rejection when custody storage cannot be read', async () => {
    state.rows[0]!.session.provider = '';
    state.acceptedMessage.mockImplementation(() => { throw new Error('receipt storage unavailable'); });
    expect(await service.send({ conversationId: 'conv-1', text: 'hello', clientMessageId: 'input' })).toMatchObject({ ok: false, error: { admission: 'uncertain', message: 'receipt storage unavailable' } });
  });

  it('joins the original admission while its result is uncertain and never dispatches twice', async () => {
    let finish!: (value: { accepted: 'queued' }) => void;
    state.deliverText = vi.fn(() => new Promise(resolve => { finish = resolve; }));
    const first = service.send({ conversationId: 'conv-1', text: 'hello', clientMessageId: 'input' });
    state.rows[0]!.session.provider = '';
    const replay = service.send({ conversationId: 'conv-1', text: 'hello', clientMessageId: 'input' });
    expect(await service.send({ conversationId: 'conv-1', text: 'changed text', clientMessageId: 'input' })).toMatchObject({ ok: false, error: { admission: 'uncertain' } });
    finish({ accepted: 'queued' });
    expect(await replay).toEqual(await first);
    expect((await replay).ok).toBe(true);
    expect(state.deliverText).toHaveBeenCalledTimes(1);
  });

  it('retains explicit steering through admission and rejects a replay that changes that intent', async () => {
    let finish!: (value: { accepted: 'queued' }) => void;
    state.deliverText = vi.fn(() => new Promise(resolve => { finish = resolve; }));
    const first = service.send({ conversationId: 'conv-1', text: 'hello', clientMessageId: 'steered-input', steerIfBusy: true });
    expect(state.deliverText).toHaveBeenCalledWith(expect.objectContaining({ id: 'conv-1' }), expect.objectContaining({ text: 'hello', clientMessageId: 'steered-input', steerIfBusy: true }), undefined);
    expect(await service.send({ conversationId: 'conv-1', text: 'hello', clientMessageId: 'steered-input' })).toMatchObject({ ok: false, error: { admission: 'uncertain' } });
    finish({ accepted: 'queued' });
    expect(await first).toMatchObject({ ok: true, value: { clientMessageId: 'steered-input', admission: 'accepted' } });
    expect(state.deliverText).toHaveBeenCalledTimes(1);
  });

  it('recognizes a durable steered input after a lost ACK without admitting it a second time', async () => {
    state.acceptedMessage.mockReturnValue({ id: 'steered-input', sessionId: 'conv-1', sender: 'user', content: 'hello',
      metadata: JSON.stringify({ kind: 'session-direct', delivery: { queue: true, steerIfBusy: true } }) });
    expect(await service.send({ conversationId: 'conv-1', text: 'hello', clientMessageId: 'steered-input', steerIfBusy: true }))
      .toMatchObject({ ok: true, value: { admission: 'accepted' } });
    expect(await service.send({ conversationId: 'conv-1', text: 'hello', clientMessageId: 'steered-input' })).toMatchObject({ ok: false, error: { admission: 'uncertain' } });
    expect(state.deliverText).not.toHaveBeenCalled();
  });

  it('没人订阅之后到点才 dispose', async () => {
    vi.useFakeTimers();
    try {
      const { timeline } = makeTimeline();
      service.setSessionTimelineFactory(async () => timeline);
      await service.snapshot({ conversationId: 'conv-1' });
      vi.advanceTimersByTime(59_000);
      expect(timeline.disposed).toBe(0);
      vi.advanceTimersByTime(2_000);
      expect(timeline.disposed).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  // ── 活运行时的待答审批 ───────────────────────────────────────────────────
  //
  // ACP 的审批是 `session/request_permission` —— 请求应答，不进会话记录。读侧永远看不到它，
  // 所以这条通道是唯一能让手机知道「有人在等你批」的路。

  it('ACP 腿：运行时报的待答审批进快照，成为可答的一项', async () => {
    const { timeline } = makeTimeline();
    service.setSessionTimelineFactory(async () => timeline);
    await service.snapshot({ conversationId: 'conv-1' });
    expect(state.pendingWatchCalls).toEqual(['conv-1']);

    state.emitPending?.([
      {
        itemId: 'req-live-1',
        kind: 'permission',
        title: 'Write',
        detail: 'need-approval.txt',
        options: [
          { optionId: 'allow', name: '允许' },
          { optionId: 'reject', name: '拒绝' },
        ],
      },
    ], []);

    const snapshot = await service.snapshot({ conversationId: 'conv-1' });
    expect(snapshot).toMatchObject({
      ok: true,
      value: {
        settlements: [
          { itemId: 'req-live-1', state: 'pending', title: 'Write', options: expect.any(Array) },
        ],
      },
    });
  });

  it('ACP 腿：运行时里排着的提示进快照（桌面「Queued prompts」那一份），桌面删掉就跟着没了', async () => {
    const { timeline } = makeTimeline();
    service.setSessionTimelineFactory(async () => timeline);
    await service.snapshot({ conversationId: 'conv-1' });
    state.emitPending?.([], [{ id: 'qp-1', text: '排着的那句', origin: 'manual' }]);
    expect(await service.snapshot({ conversationId: 'conv-1' })).toMatchObject({
      ok: true,
      value: { queuedPrompts: [{ id: 'qp-1', text: '排着的那句' }] },
    });
    state.emitPending?.([], []);
    expect(await service.snapshot({ conversationId: 'conv-1' })).toMatchObject({ ok: true, value: { queuedPrompts: [] } });
  });

  it('TUI 腿不订阅待答审批：那条腿上根本没有可结算的请求 id', async () => {
    state.rows = [row({ runtime: 'pty' })];
    service.setSessionTimelineFactory(async () => makeTimeline().timeline);
    await service.snapshot({ conversationId: 'conv-1' });
    // 阴性对照：换成 ACP 那一行，同一段代码必须订阅（否则这条断言对任何实现都成立）。
    expect(state.pendingWatchCalls).toEqual([]);
    service.resetSessionTimelineService();
    state.rows = [row({ runtime: 'acp' })];
    service.setSessionTimelineFactory(async () => makeTimeline().timeline);
    await service.snapshot({ conversationId: 'conv-1' });
    expect(state.pendingWatchCalls).toEqual(['conv-1']);
  });

  // ⚠️ 这一条断言的是「空」——接线整个断掉它照样绿。它的阳性对照是上面
  //    「运行时报的待答审批进快照」那一条：同一段代码、只差 watch 给不给得出订阅。
  it('这台机器没有 ACP 运行时进程时照常可读，只是没有审批卡', async () => {
    state.pendingWatchAvailable = false;
    service.setSessionTimelineFactory(async () => makeTimeline().timeline);
    const snapshot = await service.snapshot({ conversationId: 'conv-1' });
    expect(snapshot).toMatchObject({ ok: true, value: { settlements: [] } });
  });

  it('没有会话状态事实源时,订阅整机列表必须响亮失败', async () => {
    service.setSessionStatusFeed(null);
    const result = await service.subscribeSessions('subs-1', vi.fn());
    // ❌ 不许返回一个「订上了但永远不推」的成功:手机会一直等一个不会来的提醒,
    // 而屏幕上看不出任何异常。
    expect(result).toMatchObject({ ok: false, error: { code: 'status_feed_missing' } });
  });

  it('订上那一刻推一份整的;之后状态一变只推变了的那一行,连着的几跳合成一次;没变就不推', async () => {
    vi.useFakeTimers();
    try {
      let fire: (() => void) | null = null;
      let stopped = 0;
      service.setSessionStatusFeed((cb) => {
        fire = () => cb({
          sessionId: 'conv-1',
          projectId: 'project-1',
          reading: { status: 'needs_user', detail: 'approval', running: true, background: null },
          unseen: true,
          reviewGate: null,
          providerBlocker: null,
          statusSourceFault: null,
        });
        return () => { stopped += 1; };
      });
      state.rows = [row(), row({ id: 'conv-2', title: '会话二' })];
      const emit = vi.fn();
      expect(await service.subscribeSessions('subs-1', emit)).toMatchObject({ ok: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(emit).toHaveBeenCalledTimes(1);
      expect(emit.mock.calls[0][0].full.sessions.map((s: { conversationId: string }) => s.conversationId)).toEqual(['conv-1', 'conv-2']);

      // 连跳三下(working → needs_user → …)只该推一份,而且只有变了的那一行。
      state.rows = [row({ agentStatus: 'needs_user' }), row({ id: 'conv-2', title: '会话二' })];
      fire!();
      fire!();
      fire!();
      await vi.advanceTimersByTimeAsync(250);
      expect(emit).toHaveBeenCalledTimes(2);
      expect(emit.mock.calls[1][0]).toMatchObject({ subscriptionId: 'subs-1', removed: [] });
      expect(emit.mock.calls[1][0].changed.map((s: { conversationId: string }) => s.conversationId)).toEqual(['conv-1']);
      expect(emit.mock.calls[1][0]).not.toHaveProperty('full');

      // 又响了一下但列表没变:不推。
      fire!();
      await vi.advanceTimersByTimeAsync(250);
      expect(emit).toHaveBeenCalledTimes(2);

      // 退订之后不再推,且真的把上游那条 tap 停了。
      service.unsubscribeSessions('subs-1');
      expect(stopped).toBe(1);
      state.rows = [row({ agentStatus: 'idle' })];
      fire!();
      await vi.advanceTimersByTimeAsync(250);
      expect(emit).toHaveBeenCalledTimes(2);
    } finally {
      service.setSessionStatusFeed(null);
      vi.useRealTimers();
    }
  });

  it('等底期间被退订:不推整份、上游的 tap 摘掉、map 里不留这一条;等底期间的变化在底之后补推一次', async () => {
    const read = roster.read;
    try {
      service.setSessionStatusFeed(() => () => undefined);
      state.rows = [row()];
      // 一:等底期间退订
      let release: () => void = () => undefined;
      roster.read = () => new Promise((resolve) => { release = () => resolve(new Map([['conv-1', 'user:agent-1']])); });
      const emit = vi.fn();
      const pending = service.subscribeSessions('subs-gone', emit);
      service.unsubscribeSessions('subs-gone');
      release();
      expect(await pending).toMatchObject({ ok: false, error: { code: 'unsubscribed' } });
      expect(emit).not.toHaveBeenCalled();
      expect(mainTaps.size).toBe(0);
      // 再退订一次也拆不到什么(map 里没有它)
      service.unsubscribeSessions('subs-gone');

      // 二:等底期间来了变化 ⇒ 底推出去之后补一次。变化信号在等底时到(那时还推不了),行在之后才改:
      // 没有「补一次」,这一下就丢了 —— 之后再也没有信号来推它。
      vi.useFakeTimers();
      roster.read = () => new Promise((resolve) => { release = () => resolve(new Map([['conv-1', 'user:agent-1']])); });
      const emit2 = vi.fn();
      const pending2 = service.subscribeSessions('subs-late', emit2);
      broadcast('session:changed', { conversationId: 'conv-1', projectId: 'project-1', changes: { title: 'changed while listing' } });
      roster.read = read;
      release();
      expect(await pending2).toMatchObject({ ok: true });
      expect(emit2).toHaveBeenCalledTimes(1);
      expect(emit2.mock.calls[0]![0]).toHaveProperty('full');
      state.rows = [row({ title: 'changed while listing' })];
      await vi.advanceTimersByTimeAsync(250);
      expect(emit2).toHaveBeenCalledTimes(2);
      expect(emit2.mock.calls[1]![0].changed.map((r: { title: string }) => r.title)).toEqual(['changed while listing']);
    } finally {
      roster.read = read;
      service.unsubscribeSessions('subs-late');
      service.setSessionStatusFeed(null);
      vi.useRealTimers();
    }
  });

  it('几个订阅者共用一份:一次变化只列一次整机列表,每个订阅者各收自己的增量;最后一个退订才摘掉上游', async () => {
    vi.useFakeTimers();
    const read = roster.read;
    let lists = 0;
    try {
      let fire: (() => void) | null = null;
      let taps = 0;
      service.setSessionStatusFeed((cb) => {
        taps += 1;
        fire = () => cb({ sessionId: 'conv-1', projectId: 'project-1', reading: null, unseen: false, reviewGate: null, providerBlocker: null } as never);
        return () => { taps -= 1; };
      });
      roster.read = async () => { lists += 1; return read(); };
      state.rows = [row()];
      const emits = [vi.fn(), vi.fn(), vi.fn(), vi.fn()];
      for (const [i, emit] of emits.entries()) expect(await service.subscribeSessions(`subs-many-${i}`, emit)).toMatchObject({ ok: true });
      await vi.advanceTimersByTimeAsync(0);
      // 每个订阅者的底各算一次;上游只挂一条。
      expect(lists).toBe(4);
      expect(taps).toBe(1);
      expect(mainTaps.size).toBe(1);

      lists = 0;
      state.rows = [row({ title: 'renamed once' })];
      fire!();
      broadcast('session:changed', { conversationId: 'conv-1', projectId: 'project-1', changes: { title: 'renamed once' } });
      await vi.advanceTimersByTimeAsync(250);
      // ❌ 四个订阅者各列一遍:那是 4 份同步的整机列表连着跑在主线程上。
      expect(lists).toBe(1);
      for (const emit of emits) {
        expect(emit).toHaveBeenCalledTimes(2);
        expect(emit.mock.calls[1]![0].changed.map((r: { title: string }) => r.title)).toEqual(['renamed once']);
      }

      for (const i of [0, 1, 2]) service.unsubscribeSessions(`subs-many-${i}`);
      expect(taps).toBe(1);
      service.unsubscribeSessions('subs-many-3');
      expect(taps).toBe(0);
      expect(mainTaps.size).toBe(0);
    } finally {
      roster.read = read;
      for (const i of [0, 1, 2, 3]) service.unsubscribeSessions(`subs-many-${i}`);
      service.setSessionStatusFeed(null);
      vi.useRealTimers();
    }
  });

  it('a later subscriber whose base was read across a change gets a full list next; the others keep getting the one shared delta', async () => {
    vi.useFakeTimers();
    const read = roster.read;
    try {
      service.setSessionStatusFeed(() => () => undefined);
      state.rows = [row({ title: 'A' })];
      const first = vi.fn();
      expect(await service.subscribeSessions('subs-first', first)).toMatchObject({ ok: true });

      let release: () => void = () => undefined;
      roster.read = () => new Promise((resolve) => { release = () => { void read().then(resolve); }; });
      const second = vi.fn();
      const pending = service.subscribeSessions('subs-second', second);
      state.rows = [row({ title: 'B' })];
      broadcast('session:changed', { conversationId: 'conv-1', projectId: 'project-1', changes: { title: 'B' } });
      roster.read = read;
      release();
      expect(await pending).toMatchObject({ ok: true });
      await vi.advanceTimersByTimeAsync(250);

      expect(first.mock.calls.map(([event]) => Object.keys(event as object).filter((key) => key !== 'subscriptionId'))).toEqual([['full'], ['changed', 'removed']]);
      expect(first.mock.calls[1]![0].changed[0]).toMatchObject({ title: 'B' });
      expect(second).toHaveBeenCalledTimes(2);
      expect(second.mock.calls[1]![0]).toMatchObject({ full: { sessions: [expect.objectContaining({ title: 'B' })] } });

      state.rows = [row({ title: 'C' })];
      broadcast('session:changed', { conversationId: 'conv-1', projectId: 'project-1', changes: { title: 'C' } });
      await vi.advanceTimersByTimeAsync(250);
      expect({ ...first.mock.calls[2]![0], subscriptionId: null }).toEqual({ ...second.mock.calls[2]![0], subscriptionId: null });
      expect(second.mock.calls[2]![0].changed[0]).toMatchObject({ title: 'C' });
    } finally {
      roster.read = read;
      for (const id of ['subs-first', 'subs-second']) service.unsubscribeSessions(id);
      service.setSessionStatusFeed(null);
      vi.useRealTimers();
    }
  });

  it('a subscriber that becomes ready while a push is reading the list still gets that push, and every subscriber ends on the last list', async () => {
    vi.useFakeTimers();
    const read = roster.read;
    const gates: Array<() => void> = [];
    let holdNext = 0;
    try {
      service.setSessionStatusFeed(() => () => undefined);
      roster.read = () => {
        if (holdNext === 0) return read();
        holdNext -= 1;
        return new Promise((resolve) => { gates.push(() => { void read().then(resolve); }); });
      };
      const held: Record<string, SessionpageSessionsListResult | null> = { a: null, b: null, c: null };
      const viewer = (name: string) => (event: SessionpageSessionsEvent) => { held[name] = applySessionListEvent(held[name], event); };
      const change = async (title: string) => {
        state.rows = [row({ title })];
        broadcast('session:changed', { conversationId: 'conv-1', projectId: 'project-1', changes: { title } });
        await vi.advanceTimersByTimeAsync(250);
      };
      state.rows = [row({ title: 'r0' })];
      expect(await service.subscribeSessions('subs-a', viewer('a'))).toMatchObject({ ok: true });
      // B's base is read across revision 1, so it asks for a catch-up push.
      holdNext = 1;
      const pendingB = service.subscribeSessions('subs-b', viewer('b'));
      await change('r1');
      gates.shift()!();
      expect(await pendingB).toMatchObject({ ok: true });
      // The catch-up push reads the list (held); meanwhile C gets a revision-1 base, matching the watch's list.
      holdNext = 1;
      await vi.advanceTimersByTimeAsync(250);
      expect(gates).toHaveLength(1);
      expect(await service.subscribeSessions('subs-c', viewer('c'))).toMatchObject({ ok: true });
      // Revision 2 lands before that read returns, so the read returns it; the push after it finds nothing new.
      await change('r2');
      gates.shift()!();
      await vi.advanceTimersByTimeAsync(250);
      expect(Object.values(held).map((list) => list?.sessions[0]?.title)).toEqual(['r2', 'r2', 'r2']);
    } finally {
      roster.read = read;
      for (const id of ['subs-a', 'subs-b', 'subs-c']) service.unsubscribeSessions(id);
      service.setSessionStatusFeed(null);
      vi.useRealTimers();
    }
  });

  it('一个订阅者送不出去:别的订阅者照收;它自己的底不前移,下一次补上;全退之后新开的订阅照常收', async () => {
    vi.useFakeTimers();
    try {
      service.setSessionStatusFeed(() => () => undefined);
      state.rows = [row()];
      const healthy = vi.fn();
      let writerClosed = true;
      const flaky = vi.fn((event: object) => {
        if (writerClosed && !('full' in event)) throw new Error('writer closed');
      });
      expect(await service.subscribeSessions('subs-healthy', healthy)).toMatchObject({ ok: true });
      expect(await service.subscribeSessions('subs-flaky', flaky)).toMatchObject({ ok: true });

      state.rows = [row({ title: 'one' })];
      broadcast('session:changed', { conversationId: 'conv-1', projectId: 'project-1', changes: { title: 'one' } });
      await vi.advanceTimersByTimeAsync(250);
      expect(healthy).toHaveBeenCalledTimes(2);
      expect(flaky).toHaveBeenCalledTimes(2);
      expect(vi.mocked(log.error)).toHaveBeenCalledWith('sessionTimeline: 会话列表推送没送到', expect.objectContaining({ subscriptionId: 'subs-flaky' }));

      writerClosed = false;
      state.rows = [row({ title: 'two' })];
      broadcast('session:changed', { conversationId: 'conv-1', projectId: 'project-1', changes: { title: 'two' } });
      await vi.advanceTimersByTimeAsync(250);
      expect(healthy.mock.calls.map(([e]) => (e as { changed?: Array<{ title: string }> }).changed?.[0]?.title)).toEqual([undefined, 'one', 'two']);
      // After a failed send it gets the whole list, not a delta against a base it may or may not hold.
      expect(flaky).toHaveBeenCalledTimes(3);
      expect(flaky.mock.calls[2]![0]).toMatchObject({ subscriptionId: 'subs-flaky', full: { sessions: [expect.objectContaining({ title: 'two' })] } });

      service.unsubscribeSessions('subs-healthy');
      service.unsubscribeSessions('subs-flaky');
      expect(mainTaps.size).toBe(0);
      const later = vi.fn();
      expect(await service.subscribeSessions('subs-later', later)).toMatchObject({ ok: true });
      state.rows = [row({ title: 'three' })];
      broadcast('session:changed', { conversationId: 'conv-1', projectId: 'project-1', changes: { title: 'three' } });
      await vi.advanceTimersByTimeAsync(250);
      expect(later).toHaveBeenCalledTimes(2);
      expect(later.mock.calls[1]![0].changed[0]).toMatchObject({ title: 'three' });
    } finally {
      for (const id of ['subs-healthy', 'subs-flaky', 'subs-later']) service.unsubscribeSessions(id);
      service.setSessionStatusFeed(null);
      vi.useRealTimers();
    }
  });

  it('送到一半就抛错(这一份已经到了这个订阅者):下一次推送给它整份,哪怕列表又变回原样', async () => {
    vi.useFakeTimers();
    try {
      service.setSessionStatusFeed(() => () => undefined);
      state.rows = [row({ title: 'A' })];
      const shown: Array<{ full?: { sessions: Array<{ title: string }> }; changed?: Array<{ title: string }> }> = [];
      let failAfterDelivery = true;
      const viewer = vi.fn((event: object) => {
        shown.push(event as (typeof shown)[number]);
        if (failAfterDelivery && !('full' in event)) throw new Error('a later window failed');
      });
      expect(await service.subscribeSessions('subs-partial', viewer)).toMatchObject({ ok: true });

      state.rows = [row({ title: 'B' })];
      broadcast('session:changed', { conversationId: 'conv-1', projectId: 'project-1', changes: { title: 'B' } });
      await vi.advanceTimersByTimeAsync(250);
      expect(shown.at(-1)!.changed![0]!.title).toBe('B');

      // Back to A: the host's last good base is A, so a delta would be empty and the viewer would keep showing B.
      failAfterDelivery = false;
      state.rows = [row({ title: 'A' })];
      broadcast('session:changed', { conversationId: 'conv-1', projectId: 'project-1', changes: { title: 'A' } });
      await vi.advanceTimersByTimeAsync(250);
      expect(shown.at(-1)!.full!.sessions[0]!.title).toBe('A');

      // Resynced: back to deltas.
      state.rows = [row({ title: 'C' })];
      broadcast('session:changed', { conversationId: 'conv-1', projectId: 'project-1', changes: { title: 'C' } });
      await vi.advanceTimersByTimeAsync(250);
      expect(shown.at(-1)!.changed![0]!.title).toBe('C');
    } finally {
      service.unsubscribeSessions('subs-partial');
      service.setSessionStatusFeed(null);
      vi.useRealTimers();
    }
  });

  it('最后一个订阅者退订时还有一份在算:新订阅不等它;它算完也不再推;推送中途的变化只补算一次', async () => {
    vi.useFakeTimers();
    const read = roster.read;
    let lists = 0;
    let hold = false;
    let release: () => void = () => undefined;
    try {
      service.setSessionStatusFeed(() => () => undefined);
      roster.read = () => {
        lists += 1;
        if (!hold) return read();
        return new Promise((resolve) => { release = () => { void read().then(resolve); }; });
      };
      state.rows = [row()];
      const first = vi.fn();
      expect(await service.subscribeSessions('subs-old', first)).toMatchObject({ ok: true });

      // A push whose list read hangs; the only subscriber leaves meanwhile.
      hold = true;
      state.rows = [row({ title: 'during old read' })];
      broadcast('session:changed', { conversationId: 'conv-1', projectId: 'project-1', changes: { title: 'during old read' } });
      await vi.advanceTimersByTimeAsync(250);
      service.unsubscribeSessions('subs-old');
      hold = false;

      const next = vi.fn();
      expect(await service.subscribeSessions('subs-new', next)).toMatchObject({ ok: true });
      lists = 0;
      state.rows = [row({ title: 'new watch' })];
      // Several changes, some while this watch's own push is running: one push, then at most one more.
      broadcast('session:changed', { conversationId: 'conv-1', projectId: 'project-1', changes: { title: 'new watch' } });
      await vi.advanceTimersByTimeAsync(250);
      expect(next).toHaveBeenCalledTimes(2);
      expect(next.mock.calls[1]![0].changed[0]).toMatchObject({ title: 'new watch' });
      expect(lists).toBe(1);

      // The old watch's read finally returns: nothing is pushed for it, nothing runs again.
      release();
      await vi.advanceTimersByTimeAsync(250);
      expect(first).toHaveBeenCalledTimes(1);
      expect(next).toHaveBeenCalledTimes(2);
      expect(lists).toBe(1);

      // Changes that land while this watch's push is reading fold into exactly one more push.
      hold = true;
      lists = 0;
      for (const title of ['a', 'b', 'c', 'd']) {
        state.rows = [row({ title })];
        broadcast('session:changed', { conversationId: 'conv-1', projectId: 'project-1', changes: { title } });
        await vi.advanceTimersByTimeAsync(250);
      }
      expect(lists).toBe(1);
      hold = false;
      release();
      await vi.advanceTimersByTimeAsync(250);
      expect(lists).toBe(2);
      expect(next.mock.calls.at(-1)![0].changed[0]).toMatchObject({ title: 'd' });
    } finally {
      roster.read = read;
      for (const id of ['subs-old', 'subs-new']) service.unsubscribeSessions(id);
      service.setSessionStatusFeed(null);
      vi.useRealTimers();
    }
  });

  it('第一份整的算不出来:订阅当场失败、错误照常交回(客户端的退避接住),❌ 回一个永远不推的「订上了」', async () => {
    const read = roster.read;
    try {
      service.setSessionStatusFeed(() => () => undefined);
      state.rows = [row()];
      roster.read = async () => { throw new Error('roster unreadable'); };
      const emit = vi.fn();
      expect(await service.subscribeSessions('subs-first', emit)).toMatchObject({ ok: false, error: { code: 'sessions_list_failed' } });
      expect(emit).not.toHaveBeenCalled();
      // 失败的那一次不留订阅:之后的变化不推、上游的 tap 也已摘掉。
      expect(mainTaps.size).toBe(0);
      roster.read = read;
      expect(await service.subscribeSessions('subs-first', emit)).toMatchObject({ ok: true });
      expect(emit).toHaveBeenCalledWith(expect.objectContaining({ subscriptionId: 'subs-first', full: expect.anything() }));
    } finally {
      roster.read = read;
      service.unsubscribeSessions('subs-first');
      service.setSessionStatusFeed(null);
    }
  });

  it('名录读坏了:这一份不推,响亮记一条;下一次变化照常推', async () => {
    vi.useFakeTimers();
    const read = roster.read;
    try {
      let fire: (() => void) | null = null;
      service.setSessionStatusFeed((cb) => {
        fire = () => cb({ sessionId: 'conv-1', projectId: 'project-1', reading: null, unseen: false, reviewGate: null, providerBlocker: null } as never);
        return () => undefined;
      });
      state.rows = [row()];
      const emit = vi.fn();
      await service.subscribeSessions('subs-broken', emit);
      await vi.advanceTimersByTimeAsync(0);
      expect(emit).toHaveBeenCalledTimes(1);
      roster.read = async () => { throw new Error('roster unreadable'); };
      state.rows = [row({ title: 'renamed' })];
      fire!();
      await vi.advanceTimersByTimeAsync(250);
      expect(emit).toHaveBeenCalledTimes(1);
      expect(vi.mocked(log.error)).toHaveBeenCalledWith('sessionTimeline: 会话列表推送列不出来', expect.objectContaining({ subscribers: 1 }));
      roster.read = read;
      fire!();
      await vi.advanceTimersByTimeAsync(250);
      expect(emit).toHaveBeenCalledTimes(2);
      expect(emit.mock.calls[1][0].changed[0]).toMatchObject({ conversationId: 'conv-1', title: 'renamed' });
    } finally {
      roster.read = read;
      service.unsubscribeSessions('subs-broken');
      service.setSessionStatusFeed(null);
      vi.useRealTimers();
    }
  });

  it('会话增删与置顶、改名、归档、换父会话不经状态写入者,也各推一次变化;别的字段不推;退订后不再推', async () => {
    vi.useFakeTimers();
    try {
      service.setSessionStatusFeed(() => () => undefined);
      state.rows = [row()];
      const emit = vi.fn();
      expect(await service.subscribeSessions('subs-1', emit)).toMatchObject({ ok: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(emit).toHaveBeenCalledTimes(1);
      const at = { conversationId: 'conv-1', projectId: 'project-1' };
      let n = 0;
      // 每一下都让列表真的变一点(标题),推出去的就是那一行。
      const pushesAfter = async (channel: string, data: unknown) => {
        n += 1;
        state.rows = [row({ title: `t${n}` })];
        const before = emit.mock.calls.length;
        broadcast(channel, data);
        await vi.advanceTimersByTimeAsync(250);
        return emit.mock.calls.length - before;
      };

      expect(await pushesAfter('session:changed', { ...at, changes: { isPinned: true } })).toBe(1);
      expect(await pushesAfter('session:changed', { ...at, changes: { title: 'New name' } })).toBe(1);
      expect(await pushesAfter('session:changed', { ...at, changes: { archivedAt: null } })).toBe(1);
      expect(await pushesAfter('session:changed', { ...at, changes: { parentSessionId: null } })).toBe(1);
      expect(await pushesAfter('session:created', { session: { id: 'conv-2' } })).toBe(1);
      // #7221 行上那枚定时标记:排上 / 取消 / 到点 / 没送到都经 automation:* 两条。
      expect(await pushesAfter('automation:changed', { automationId: 'a-1' })).toBe(1);
      expect(await pushesAfter('automation:run-changed', { automationId: 'a-1', run: {} })).toBe(1);
      // 列表上不画的字段、别的频道:不为它们重列。
      expect(await pushesAfter('session:changed', { ...at, changes: { lastInteractedAt: '2026-09-27T10:00:00Z' } })).toBe(0);
      expect(await pushesAfter('task:changed', { ...at, changes: { title: 'x' } })).toBe(0);

      service.unsubscribeSessions('subs-1');
      expect(await pushesAfter('session:changed', { ...at, changes: { isPinned: false } })).toBe(0);
      expect(mainTaps.size).toBe(0);
    } finally {
      service.setSessionStatusFeed(null);
      vi.useRealTimers();
    }
  });

  it('时间线被拆时那条订阅也一起拆掉', async () => {
    vi.useFakeTimers();
    try {
      service.setSessionTimelineFactory(async () => makeTimeline().timeline);
      await service.snapshot({ conversationId: 'conv-1' });
      expect(state.pendingWatchDisposed).toBe(0);
      vi.advanceTimersByTime(61_000);
      expect(state.pendingWatchDisposed).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  // D-31 (L11 复核 67): the host's ask for an agent — an App install — kept on the session's timeline, for a chat-UI session
  // and a terminal one alike; `respond` settles it once and hands it to the host. Nothing at this layer answers it for the
  // person (125 10-06: the full-access auto-approve sits in the runtime, which this ask never goes through).
  describe('D-31 the host asks the person in the session', () => {
    const ask = (itemId = 'host-1') => ({
      itemId,
      kind: 'permission' as const,
      title: 'Claude 1: install Reader',
      options: [
        { optionId: 'install', name: 'Install', kind: 'allow_once' },
        { optionId: 'decline', name: 'Do not install', kind: 'reject_once' },
      ],
      origin: { source: 'app-install' as const, payload: { request: { manifestDigest: 'digest-r' } } },
    });
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
    const settled = (promise: Promise<unknown>) => Promise.race([promise, flush().then(() => 'still asked')]);
    beforeEach(() => {
      state.hostWaits = [];
    });

    it('reviewing an unreadable remote manifest answers the ask and completes server consent as declined', async () => {
      const { timeline } = makeTimeline();
      service.setSessionTimelineFactory(async () => timeline);
      const installed = askInstallInSession('conv-1', {
        sourceDir: '/tmp/reader',
        manifest: { id: 'reader', name: 'Reader', version: '1.0.0', apiVersion: EXTENSION_API_VERSION_MIN_SUPPORTED - 1,
          defaultLocale: 'en', entry: 'main.html', contributes: { tabs: [{ name: 'main', title: 'Reader' }] } },
        manifestDigest: 'digest-r', revokedPermissions: [], given: { first: true },
      } as never, { name: 'Agent', agentUserId: null }, {
        timeline: async () => ({ ask: asks.ask, respond: service.respond }),
        window: null, closeWindow: async () => undefined,
      });
      try {
        await flush();
        const snapshot = await service.snapshot({ conversationId: 'conv-1' });
        if (!snapshot.ok) throw new Error(snapshot.error.message);
        const pending = snapshot.value.settlements[0]!;
        expect(pending.state).toBe('pending');
        const respond = vi.fn((answer: { optionId: string; digest?: string }) => service.respond({
          conversationId: 'conv-1', itemId: pending.itemId, kind: 'permission', by: 'desktop', ...answer,
        }));
        await expect(answerAppInstall({
          itemId: pending.itemId, ask: pending.origin!.payload as AppInstallAsk, optionId: 'install', respond,
        })).rejects.toThrow('This install asks about a manifest this build cannot read');
        expect(respond).toHaveBeenCalledExactlyOnceWith({ optionId: 'decline' });
        await expect(installed).resolves.toEqual({ outcome: 'declined' });
        expect((await timeline.getSnapshot()).settlements).toMatchObject([{ state: 'resolved', optionId: 'decline', resolvedBy: 'desktop' }]);
      } finally {
        asks.withdrawAll('conv-1', 'app-install');
      }
    });

    it('a host question works on ACP, validates answers and commits only the first explicit answer', async () => {
      state.rows = [row({ runtime: 'acp' })];
      service.setSessionTimelineFactory(async () => makeTimeline().timeline);
      const answered = asks.ask('conv-1', {
        itemId: 'agent-question:budget', kind: 'question', title: '预算？',
        questions: [{ question: '预算？', multiSelect: false, options: [{ optionId: '300', name: '300 元' }, { optionId: '500', name: '500 元' }] }],
        options: [], askedAt: 123, origin: { source: 'agent-question', payload: {} },
      }, { signal: new AbortController().signal });
      const snapshot = await service.snapshot({ conversationId: 'conv-1' });
      expect(snapshot).toMatchObject({ ok: true, value: { settlements: [expect.objectContaining({ questions: [expect.objectContaining({ question: '预算？' })], state: 'pending' })] } });
      const input = { conversationId: 'conv-1', itemId: 'agent-question:budget', kind: 'question' as const, by: 'desktop' };
      expect(await service.respond({ ...input, answers: [{ selected: ['obsolete'] }] })).toMatchObject({ ok: false, error: { code: 'answer_invalid' } });
      expect(await settled(answered)).toBe('still asked');
      expect(await service.respond({ ...input, answers: [{ selected: ['300'] }] })).toMatchObject({ ok: true, value: { accepted: true } });
      await expect(answered).resolves.toMatchObject({ answers: [{ selected: ['300'] }], by: 'desktop' });
      expect(await service.respond({ ...input, by: 'phone', answers: [{ selected: ['500'] }] })).toMatchObject({ ok: true, value: { accepted: false } });
      expect(state.deliverPermission).not.toHaveBeenCalled();
      expect(state.permissionChannelError).not.toHaveBeenCalled();
    });

    it.each([false, true])('accepts an explicit skip only when advertised by the host: %s', async supported => {
      state.rows = [row({ runtime: 'acp' })];
      service.setSessionTimelineFactory(async () => makeTimeline().timeline);
      const answered = asks.ask('conv-1', {
        itemId: 'agent-question:skip', kind: 'question', title: 'Which?',
        questions: [{ question: 'Which?', multiSelect: false, options: [{ optionId: 'one', name: 'One' }] }],
        ...(supported ? { skippable: true as const } : {}),
        options: [], origin: { source: 'agent-question', payload: {} },
      }, { signal: new AbortController().signal });
      const input = { conversationId: 'conv-1', itemId: 'agent-question:skip', kind: 'question' as const, by: 'phone', answers: [{ selected: [], skipped: true as const }] };
      const result = await service.respond(input);
      if (supported) {
        expect(result).toMatchObject({ ok: true, value: { accepted: true, settlement: { state: 'resolved', skippable: true } } });
        await expect(answered).resolves.toMatchObject({ answers: input.answers });
        expect(await service.respond(input)).toMatchObject({ ok: true, value: { accepted: false } });
      } else {
        expect(result).toMatchObject({ ok: false, error: { code: 'answer_invalid' } });
        expect(await settled(answered)).toBe('still asked');
        asks.withdrawAll('conv-1', 'agent-question');
      }
    });

    it.each([false, true])('only a host advertising discussion can end the wait this way: %s', async supported => {
      service.setSessionTimelineFactory(async () => makeTimeline().timeline);
      const answered = asks.ask('conv-1', {
        itemId: 'agent-question:discuss', kind: 'question', title: 'Which?',
        questions: [{ question: 'Which?', multiSelect: false, options: [] }],
        ...(supported ? { canDiscuss: true as const } : {}), options: [], origin: { source: 'agent-question', payload: {} },
      }, { signal: new AbortController().signal });
      const input = { conversationId: 'conv-1', itemId: 'agent-question:discuss', kind: 'question' as const, discuss: true as const, by: 'phone' };
      const result = await service.respond(input);
      if (supported) {
        expect(result).toMatchObject({ ok: true, value: { accepted: true, settlement: { state: 'resolved', optionId: 'discuss' } } });
        await expect(answered).resolves.toEqual({ optionId: 'discuss', by: 'phone' });
        expect(await service.respond({ ...input, answers: [{ selected: [], other: 'late' }] })).toMatchObject({ ok: true, value: { accepted: false } });
        await vi.dynamicImportSettled();
        expect(state.hostWaits.at(-1)).toMatchObject({ open: false });
      } else {
        expect(result).toMatchObject({ ok: false, error: { code: 'answer_invalid' } });
        expect(await settled(answered)).toBe('still asked');
        asks.withdrawAll('conv-1', 'agent-question');
      }
    });

    it('a question keeps the session waiting on the person (a question wait) until it is withdrawn on interruption', async () => {
      state.rows = [row({ runtime: 'acp' })];
      service.setSessionTimelineFactory(async () => makeTimeline().timeline);
      const answered = asks.ask('conv-1', {
        itemId: 'agent-question:async', kind: 'question', title: 'Which?',
        questions: [{ question: 'Which?', multiSelect: false, options: [{ optionId: 'one', name: 'One' }] }],
        options: [], origin: { source: 'agent-question', payload: {} },
      }, { signal: new AbortController().signal });
      await service.snapshot({ conversationId: 'conv-1' });
      await vi.dynamicImportSettled();
      expect(state.hostWaits).toEqual([{ sessionId: 'conv-1', id: 'host-ask:agent-question:async', open: true, waitKind: 'question' }]);
      expect(await settled(answered)).toBe('still asked');
      asks.withdrawAll('conv-1', 'agent-question');
      await expect(answered).resolves.toBe('withdrawn');
      await vi.dynamicImportSettled();
      expect(state.hostWaits.at(-1)).toEqual({ sessionId: 'conv-1', id: 'host-ask:agent-question:async', open: false, waitKind: 'question' });
      expect(await service.respond({ conversationId: 'conv-1', itemId: 'agent-question:async', kind: 'question', answers: [{ selected: ['one'] }], by: 'desktop' }))
        .toMatchObject({ ok: true, value: { accepted: false, settlement: { state: 'cancelled' } } });
    });

    it.each(['session:archived', 'session:deleted'] as const)('on %s, withdraws what its agent asked the person for, and no other session\'s', async event => {
      service.setSessionTimelineFactory(async () => makeTimeline().timeline);
      state.rows = [row({ runtime: 'acp' }), row({ id: 'conv-2', runtime: 'acp' })];
      const request = { itemId: 'password:1', kind: 'permission' as const, title: 'Fill?', options: [], origin: { source: 'password' as const, payload: {} } };
      const [gone, other] = ['conv-1', 'conv-2'].map(id => asks.ask(id, request, { signal: new AbortController().signal }));
      const { sessionEvents } = await import('../sessions/session-events');
      sessionEvents._emit(event, 'conv-1');
      await expect(gone).resolves.toBe('withdrawn');
      expect(await settled(other!)).toBe('still asked');
      asks.withdrawAll('conv-2', 'password');
    });

    it('leaves a host question pending when sent only an option identifier', async () => {
      service.setSessionTimelineFactory(async () => makeTimeline().timeline);
      const controller = new AbortController();
      const itemId = 'agent-question:full-answer';
      const answered = asks.ask('conv-1', {
        itemId, kind: 'question', title: 'Which?',
        questions: [{ question: 'Which?', multiSelect: false, options: [{ optionId: 'one', name: 'One' }] }],
        options: [], origin: { source: 'agent-question', payload: {} },
      }, { signal: controller.signal });
      try {
        await service.snapshot({ conversationId: 'conv-1' });
        expect(await service.respond({ conversationId: 'conv-1', itemId, kind: 'permission', optionId: 'one', by: 'phone' }))
          .toMatchObject({ ok: false, error: { code: 'answer_invalid' } });
        expect(await settled(answered)).toBe('still asked');
        expect(state.deliverPermission).not.toHaveBeenCalled();
      } finally {
        controller.abort();
        await answered;
      }
    });

    it('a disconnected host question is withdrawn; an old answer cannot revive it', async () => {
      service.setSessionTimelineFactory(async () => makeTimeline().timeline);
      const clock = new AbortController();
      const answered = asks.ask('conv-1', { itemId: 'agent-question:gone', kind: 'question', title: '继续？', questions: [{ question: '继续？', multiSelect: false, options: [] }], options: [], origin: { source: 'agent-question', payload: {} } }, { signal: clock.signal });
      await service.snapshot({ conversationId: 'conv-1' });
      clock.abort();
      await expect(answered).resolves.toBe('withdrawn');
      const late = await service.respond({ conversationId: 'conv-1', itemId: 'agent-question:gone', kind: 'question', answers: [{ selected: [], other: '继续' }], by: 'phone' });
      expect(late).toMatchObject({ ok: true, value: { accepted: false, settlement: { state: 'cancelled' } } });
    });

    it.each([
      ['app-install', 'acp'], ['app-install', 'pty'], ['device-capability', 'acp'], ['device-capability', 'pty'],
    ] as const)('Deny and send on %s (%s) delivers the next message only once', async (source, runtime) => {
      state.rows = [row({ runtime })];
      const { timeline } = makeTimeline();
      service.setSessionTimelineFactory(async () => timeline);
      await service.snapshot({ conversationId: 'conv-1' });
      state.deliverText.mockResolvedValue({ accepted: 'started' });
      const payload = source === 'app-install' ? { request: { manifest: { name: 'Reader' } } }
        : { group: 'sample', groupTitle: { 'en-US': 'Sample' }, action: 'sample', requester: { name: 'Agent', agentUserId: null } };
      const options = source === 'app-install' ? ask().options : [
        { optionId: 'allow', name: 'Allow', kind: 'allow_always' },
        { optionId: 'decline', name: 'Do not allow', kind: 'reject_once' },
      ];
      const answered = asks.ask('conv-1', { ...ask(), options, origin: { source, payload } }, {});
      const item = (await timeline.getSnapshot()).settlements.find(one => one.itemId === 'host-1')!;
      const { clickHostDenial } = await import('../../../../../../../tests/support/clickHostDenial');
      await clickHostDenial(item, runtime, 'Try another way', async answer => {
        const result = await service.respond({ ...answer, conversationId: 'conv-1', by: 'phone' });
        if (!result.ok) throw new Error(result.error.message);
        return result.value;
      });
      expect(await settled(answered)).toEqual({ optionId: 'decline', by: 'phone' });
      const second = await service.respond({ conversationId: 'conv-1', itemId: item.itemId, kind: 'permission', optionId: 'decline', by: 'desktop', note: 'Too late' });
      expect(second).toMatchObject({ ok: true, value: { accepted: false } });
      expect(state.deliverText).toHaveBeenCalledTimes(1);
      const sent = state.deliverText.mock.calls[0]?.[1];
      expect(sent).toMatchObject({ text: 'Try another way', afterTurn: true });
      expect(sendNow).toHaveBeenCalledWith('conv-1', sent?.clientMessageId, runtime === 'acp' ? originalTurn : undefined);
    });

    it('a lost cancel acknowledgement after admission does not reject or replay the note', async () => {
      const { timeline } = makeTimeline();
      service.setSessionTimelineFactory(async () => timeline);
      await service.snapshot({ conversationId: 'conv-1' });
      const answered = asks.ask('conv-1', ask(), {});
      state.deliverText.mockResolvedValue({ accepted: 'queued' });
      sendNow.mockRejectedValueOnce(new Error('lost interrupt ACK'));
      const input = { conversationId: 'conv-1', itemId: 'host-1', optionId: 'decline', kind: 'permission', by: 'desktop', note: 'next' } as const;
      expect(await service.respond(input)).toMatchObject({ ok: true, value: { accepted: true } });
      await answered;
      expect(await service.respond(input)).toMatchObject({ ok: true, value: { accepted: false } });
      expect(state.deliverText).toHaveBeenCalledOnce();
    });

    it.each(['rejected', 'uncertain', 'confirmed'] as const)('preserves note admission on the phone: %s', async outcome => {
      const { timeline } = makeTimeline();
      service.setSessionTimelineFactory(async () => timeline);
      await service.snapshot({ conversationId: 'conv-1' });
      const answered = asks.ask('conv-1', { ...ask(), origin: { source: 'app-install', payload: { request: { manifest: { name: 'Reader' } } } } }, {});
      const item = (await timeline.getSnapshot()).settlements.find(one => one.itemId === 'host-1')!;
      state.deliverText.mockImplementationOnce(async (_, input) => {
        if (outcome === 'confirmed') state.acceptedMessage.mockReturnValue({
          id: input.clientMessageId, sessionId: 'conv-1', sender: 'user', content: '/clear', metadata: JSON.stringify({ kind: 'session-direct' }),
        });
        throw new SessionInputAdmissionError('no reply', outcome === 'rejected' ? 'rejected' : 'uncertain');
      });
      const restore = vi.fn();
      let code: string | undefined;
      const { clickHostDenial } = await import('../../../../../../../tests/support/clickHostDenial');
      await clickHostDenial(item, 'acp', '/clear', async answer => {
        const result = await service.respond({ ...answer, conversationId: 'conv-1', by: 'phone' });
        if (!result.ok) {
          code = result.error.code;
          throw Object.assign(new Error(result.error.message), { code });
        }
        return result.value;
      }, restore);
      expect(await settled(answered)).toEqual({ optionId: 'decline', by: 'phone' });
      expect(state.deliverText).toHaveBeenCalledTimes(1);
      expect(code).toBe(outcome === 'confirmed' ? undefined : outcome === 'rejected' ? 'note_not_sent' : 'note_uncertain');
      if (outcome === 'rejected') expect(restore).toHaveBeenCalledExactlyOnceWith('/clear');
      else expect(restore).not.toHaveBeenCalled();
    });

    it('a terminal session too: on its timeline, answered there, handed to the host — never to a runtime', async () => {
      state.rows = [row({ runtime: 'pty' })];
      service.setSessionTimelineFactory(async () => makeTimeline().timeline);
      await service.snapshot({ conversationId: 'conv-1' });
      const answered = asks.ask('conv-1', ask(), { signal: new AbortController().signal });
      const before = await service.snapshot({ conversationId: 'conv-1' });
      expect(before).toMatchObject({ ok: true, value: { settlements: [{ itemId: 'host-1', state: 'pending', origin: { source: 'app-install' } }] } });
      const result = await service.respond({ conversationId: 'conv-1', itemId: 'host-1', kind: 'permission', optionId: 'install', digest: 'digest-r', by: 'phone' });
      expect(result).toMatchObject({ ok: true, value: { accepted: true, settlement: { resolvedBy: 'phone' } } });
      await expect(answered).resolves.toEqual({ optionId: 'install', by: 'phone', digest: 'digest-r' });
      // The terminal leg has no channel for the harness's approvals: never asked, never consulted for the host's.
      expect(state.deliverPermission).not.toHaveBeenCalled();
      expect(state.permissionChannelError).not.toHaveBeenCalled();
      // The status writer is imported when first asked: let that import land, then both edges are in, in order.
      await vi.dynamicImportSettled();
      expect(state.hostWaits).toEqual([
        { sessionId: 'conv-1', id: 'host-ask:host-1', open: true, waitKind: 'approval' },
        { sessionId: 'conv-1', id: 'host-ask:host-1', open: false, waitKind: 'approval' },
      ]);
    });

    it('nothing here answers it for the person: it stays asked, the runtime\'s own approvals beside it', async () => {
      const { timeline } = makeTimeline();
      service.setSessionTimelineFactory(async () => timeline);
      await service.snapshot({ conversationId: 'conv-1' });
      const clock = new AbortController();
      const answered = asks.ask('conv-1', ask(), { signal: clock.signal });
      // The runtime reports its own set (none now, then one): the host's ask is not its to drop.
      state.emitPending?.([], []);
      state.emitPending?.([{ itemId: 'req-1', kind: 'permission', title: 'Run a command', options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] }], []);
      await expect(settled(answered)).resolves.toBe('still asked');
      expect((await timeline.getSnapshot()).settlements.map((one) => [one.itemId, one.state])).toEqual(
        expect.arrayContaining([['host-1', 'pending'], ['req-1', 'pending']])
      );
      // Asks live in the module, past the reset between cases: withdrawn here, so none is out when the next case opens.
      clock.abort();
      await answered;
    });

    it('an answer the host refuses leaves it asked; a taken one settles it — once', async () => {
      service.setSessionTimelineFactory(async () => makeTimeline().timeline);
      const answered = asks.ask('conv-1', ask(), {
        signal: new AbortController().signal,
        refuse: (answer) => (answer.optionId === 'install' && answer.digest !== 'digest-r' ? 'nobody saw what it may do' : null),
      });
      const bare = await service.respond({ conversationId: 'conv-1', itemId: 'host-1', kind: 'permission', optionId: 'install', by: 'old-phone' });
      expect(bare).toMatchObject({ ok: false, error: { code: 'host_ask_refused', message: 'nobody saw what it may do' } });
      await expect(settled(answered)).resolves.toBe('still asked');
      const first = await service.respond({ conversationId: 'conv-1', itemId: 'host-1', kind: 'permission', optionId: 'decline', by: 'desktop' });
      const second = await service.respond({ conversationId: 'conv-1', itemId: 'host-1', kind: 'permission', optionId: 'install', digest: 'digest-r', by: 'phone' });
      expect(first).toMatchObject({ ok: true, value: { accepted: true } });
      expect(second).toMatchObject({ ok: true, value: { accepted: false, settlement: { resolvedBy: 'desktop' } } });
      await expect(answered).resolves.toMatchObject({ optionId: 'decline', by: 'desktop' });
    });

    it("the host's clock runs out: withdrawn, cancelled where it was shown, and a late answer is told so", async () => {
      service.setSessionTimelineFactory(async () => makeTimeline().timeline);
      await service.snapshot({ conversationId: 'conv-1' });
      const clock = new AbortController();
      const answered = asks.ask('conv-1', ask(), { signal: clock.signal });
      clock.abort();
      await expect(answered).resolves.toBe('withdrawn');
      const late = await service.respond({ conversationId: 'conv-1', itemId: 'host-1', kind: 'permission', optionId: 'install', digest: 'digest-r', by: 'phone' });
      expect(late).toMatchObject({ ok: true, value: { accepted: false, settlement: { itemId: 'host-1', state: 'cancelled' } } });
    });

    it('no such session here: unavailable (the host asks in its window alone)', async () => {
      await expect(asks.ask('conv-nope', ask(), { signal: new AbortController().signal })).resolves.toBe('unavailable');
    });

    it('the registered App deadline withdraws the same settlement at 280 seconds', async () => {
      vi.useFakeTimers();
      try {
        state.rows = [row()];
        const fake = makeTimeline();
        service.setSessionTimelineFactory(async () => fake.timeline);
        const answer = asks.ask('conv-1', ask(), {});
        await service.snapshot({ conversationId: 'conv-1' });
        await vi.advanceTimersByTimeAsync(279_999);
        expect((await fake.timeline.getSnapshot()).settlements.find(item => item.itemId === 'host-1')?.state).toBe('pending');
        await vi.advanceTimersByTimeAsync(1);
        await expect(answer).resolves.toBe('timeout');
        expect(await service.snapshot({ conversationId: 'conv-1' })).toMatchObject({ ok: true, value: { settlements: [expect.objectContaining({ itemId: 'host-1', state: 'cancelled' })] } });
      } finally { vi.useRealTimers(); }
    });

    it.each(['browser-assistance', 'retired-host-feature', 'toString'])('cancels an unknown archived Ask source %s without making the session unreadable', async source => {
      const { timeline } = makeTimeline();
      timeline.syncPendingRequests([{ ...ask('removed-host-request'), origin: { source } } as unknown as Parameters<typeof timeline.syncPendingRequests>[0][number]]);
      service.setSessionTimelineFactory(async () => timeline);
      expect(await service.snapshot({ conversationId: 'conv-1' })).toMatchObject({ ok: true, value: {
        settlements: [expect.objectContaining({ itemId: 'removed-host-request', state: 'cancelled' })],
      } });
      expect(await service.respond({ conversationId: 'conv-1', itemId: 'removed-host-request', kind: 'permission', optionId: 'install', by: 'desktop' })).toMatchObject({ ok: true, value: { accepted: false } });
    });

    it('one the archive brings back pending, asked by a process that is gone: over, never shown as still asked', async () => {
      // 10-06 A/B: B restarted with an ask out; the timeline came back from its archive with it pending and nothing here asking it.
      const { timeline } = makeTimeline();
      timeline.syncPendingRequests([ask('host-old')]);
      service.setSessionTimelineFactory(async () => timeline);
      const snapshot = await service.snapshot({ conversationId: 'conv-1' });
      expect(snapshot).toMatchObject({ ok: true, value: { settlements: [{ itemId: 'host-old', state: 'cancelled' }] } });
    });

    const archivedQuestion = (state: Settlement['state'] = 'pending'): Settlement => ({
      itemId: 'agent-question:11111111-1111-4111-8111-111111111111', kind: 'question', title: 'Which Node?',
      questions: [{ question: 'Which Node?', multiSelect: false, options: [{ optionId: 'PATH', name: 'PATH' }] }],
      origin: { source: 'agent-question', payload: { sourceLink: 'gugu-chat://22222222-2222-4222-8222-222222222222/33333333-3333-4333-8333-333333333333' } },
      state, optionId: state === 'resolved' ? '[{"selected":["PATH"]}]' : null, resolvedBy: null, resolvedAt: null,
    });

    it('restores an archived unanswered agent card without granting or answering anything', async () => {
      const fake = makeTimeline(); const card = archivedQuestion(); fake.put(card);
      service.setSessionTimelineFactory(async () => fake.timeline);
      expect(await service.snapshot({ conversationId: 'conv-1' })).toMatchObject({ ok: true, value: { settlements: [{ state: 'pending' }] } });
      expect(state.questionSend).not.toHaveBeenCalled();
      const answer = { conversationId: 'conv-1', itemId: card.itemId, kind: 'question' as const, answers: [{ selected: ['PATH'] }], by: 'desktop' };
      expect(await service.respond(answer)).toMatchObject({ ok: true, value: { accepted: true } });
      await vi.waitFor(() => expect(state.questionSend).toHaveBeenCalledTimes(1));
      expect(state.questionSend).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'conv-1', projectId: 'proj-1', clientMessageId: card.itemId.slice('agent-question:'.length), text: expect.stringContaining('"reply_to_message_id":"33333333-3333-4333-8333-333333333333"') }));
      expect(await service.respond(answer)).toMatchObject({ ok: true, value: { accepted: false } });
      expect(state.questionSend).toHaveBeenCalledTimes(1);
    });

    it('restores an unanswered card from durable state even when no transcript archive was ever written', async () => {
      const card = archivedQuestion();
      persistedQuestions.set('conv-1', [card]);
      service.setSessionTimelineFactory(async () => makeTimeline().timeline);
      expect(await service.snapshot({ conversationId: 'conv-1' })).toMatchObject({ ok: true, value: { settlements: [expect.objectContaining({ itemId: card.itemId, state: 'pending' })] } });
      expect(state.questionSend).not.toHaveBeenCalled();
      service.resetSessionTimelineService();
      service.setSessionTimelineFactory(async () => makeTimeline().timeline);
      expect(await service.snapshot({ conversationId: 'conv-1' })).toMatchObject({ ok: true, value: { settlements: [expect.objectContaining({ itemId: card.itemId, state: 'pending' })] } });
      expect(await service.respond({ conversationId: 'conv-1', itemId: card.itemId, kind: 'question', answers: [{ selected: ['PATH'] }], by: 'desktop' })).toMatchObject({ ok: true, value: { accepted: true } });
      expect(persistedQuestions.get('conv-1')?.[0].state).toBe('resolved');
      await vi.waitFor(() => expect(state.questionSend).toHaveBeenCalledTimes(1));
    });

    // codex `request_user_input_async`: the tool has returned, so the card's answer is the person's next input.
    const harnessAsked = {
      key: 'call_1', reply: { tag: 'send_user_message_question_reply', questionIds: ['["request_user_input_async","call_1",0]', '["request_user_input_async","call_1",1]'] },
      questions: [{ question: '午饭吃什么？', options: [{ label: '面' }, { label: '饭' }] }, { question: '问 @shuxue：预算 $5 够吗？', options: [] }],
    };
    const harnessCard = 'agent-question:harness:call_1';

    it('a question the harness did not wait for is one card, answered in the harness format as the next input', async () => {
      state.rows = [row({ runtime: 'acp' })];
      service.setSessionTimelineFactory(async () => makeTimeline().timeline);
      await postHarnessQuestion('conv-1', harnessAsked);
      await postHarnessQuestion('conv-1', harnessAsked);
      expect(await service.snapshot({ conversationId: 'conv-1' })).toMatchObject({ ok: true, value: { settlements: [{ itemId: harnessCard, state: 'pending' }] } });
      await vi.dynamicImportSettled();
      expect(state.hostWaits).toEqual([{ sessionId: 'conv-1', id: `host-ask:${harnessCard}`, open: true, waitKind: 'question' }]);
      expect(await service.respond({ conversationId: 'conv-1', itemId: harnessCard, kind: 'question', by: 'phone',
        answers: [{ selected: ['面'] }, { selected: [], skipped: true }] })).toMatchObject({ ok: true, value: { accepted: true } });
      await vi.waitFor(() => expect(state.questionSend).toHaveBeenCalledTimes(1));
      const { text } = state.questionSend.mock.calls[0]![0] as { text: string };
      expect(text).toBe('<send_user_message_question_reply>\n['
        + '{"answer":"面","question":"午饭吃什么？","questionItemId":"[\\"request_user_input_async\\",\\"call_1\\",0]"},'
        + '{"answer":"Skipped: the user gave no answer to this question.","question":"问 \\u0040shuxue：预算 \\u00245 够吗？","questionItemId":"[\\"request_user_input_async\\",\\"call_1\\",1]"}'
        + ']\n</send_user_message_question_reply>');
      expect(readQuestionAnswerDelivery(text)).toEqual({ state: 'answered', words: ['面', null] });
      // Reported again after it was answered (a reconnect): still the one settled card.
      await postHarnessQuestion('conv-1', harnessAsked);
      expect(persistedQuestions.get('conv-1')).toMatchObject([{ itemId: harnessCard, state: 'resolved' }]);
    });

    it('speaking to the session withdraws the harness question asked before it, and no other card', async () => {
      state.rows = [row({ runtime: 'acp' })];
      service.setSessionTimelineFactory(async () => makeTimeline().timeline);
      await postHarnessQuestion('conv-1', harnessAsked);
      void asks.ask('conv-1', { itemId: 'agent-question:own', kind: 'question', title: 'Which?',
        questions: [{ question: 'Which?', multiSelect: false, options: [] }], options: [], origin: { source: 'agent-question', payload: { answerMessageId: '44444444-4444-4444-8444-444444444444', deliveryVersion: 1 } } }, {});
      await service.snapshot({ conversationId: 'conv-1' });
      asks.withdrawHarnessQuestions('conv-1', 0);
      expect(persistedQuestions.get('conv-1')?.map(item => item.state)).toEqual(['pending', 'pending']);
      asks.withdrawHarnessQuestions('conv-1', Date.now());
      expect(persistedQuestions.get('conv-1')?.map(item => [item.itemId, item.state]))
        .toEqual([[harnessCard, 'cancelled'], ['agent-question:own', 'pending']]);
      expect(await service.respond({ conversationId: 'conv-1', itemId: harnessCard, kind: 'question', answers: [{ selected: ['面'] }, { selected: [], skipped: true }], by: 'desktop' }))
        .toMatchObject({ ok: true, value: { accepted: false, settlement: { state: 'cancelled' } } });
      expect(state.questionSend).not.toHaveBeenCalled();
      asks.withdrawAll('conv-1', 'agent-question');
    });

    it('a harness question restored after a restart is still answered in the harness format', async () => {
      state.rows = [row({ runtime: 'acp' })];
      service.setSessionTimelineFactory(async () => makeTimeline().timeline);
      await postHarnessQuestion('conv-1', harnessAsked);
      service.resetSessionTimelineService();
      service.setSessionTimelineFactory(async () => makeTimeline().timeline);
      await service.snapshot({ conversationId: 'conv-1' });
      expect(await service.respond({ conversationId: 'conv-1', itemId: harnessCard, kind: 'question', discuss: true, by: 'desktop' }))
        .toMatchObject({ ok: true, value: { accepted: true } });
      await vi.waitFor(() => expect(state.questionSend).toHaveBeenCalledTimes(1));
      expect(readQuestionAnswerDelivery((state.questionSend.mock.calls[0]![0] as { text: string }).text)).toEqual({ state: 'discuss' });
    });

    it('replays only versioned resolved cards through the same outbox id; cancelled and legacy resolved cards stay closed', async () => {
      const fake = makeTimeline(); const pending = archivedQuestion();
      const payload = { sourceLink: (pending.origin!.payload as { sourceLink: string }).sourceLink, deliveryVersion: 1, answerMessageId: '44444444-4444-4444-8444-444444444444' };
      fake.put({ ...archivedQuestion('resolved'), origin: { source: 'agent-question', payload } });
      fake.put({ ...archivedQuestion('resolved'), itemId: 'agent-question:55555555-5555-4555-8555-555555555555' });
      fake.put({ ...archivedQuestion('cancelled'), itemId: 'agent-question:66666666-6666-4666-8666-666666666666', origin: { source: 'agent-question', payload } });
      service.setSessionTimelineFactory(async () => fake.timeline);
      await service.snapshot({ conversationId: 'conv-1' });
      await vi.waitFor(() => expect(state.questionSend).toHaveBeenCalledTimes(1));
      expect(state.questionSend).toHaveBeenCalledWith(expect.objectContaining({ clientMessageId: payload.answerMessageId, text: expect.stringContaining('"selected":["PATH"]') }));
      expect((await fake.timeline.getSnapshot()).settlements.map(s => s.state)).toEqual(['resolved', 'resolved', 'cancelled']);
    });

    it('one still asked here when its timeline reopens stays asked', async () => {
      // The same process: its viewers left (the entry was archived and dropped), the ask is still out.
      const { timeline } = makeTimeline();
      timeline.syncPendingRequests([ask('host-live')]);
      service.setSessionTimelineFactory(async () => timeline);
      const clock = new AbortController();
      const answered = asks.ask('conv-1', ask('host-live'), { signal: clock.signal });
      await service.snapshot({ conversationId: 'conv-1' });
      await expect(settled(answered)).resolves.toBe('still asked');
      expect((await timeline.getSnapshot()).settlements.map((one) => [one.itemId, one.state])).toEqual([['host-live', 'pending']]);
      clock.abort();
      await answered;
    });
  });

});

/**
 * 手机点开附件卡(#7193):机器只读这条会话**真的**打开过的文件,依据是宿主记下的那一份(sessions/session-outputs.ts)。
 * 判据喂记录 + 临时文件;阴控是同一个目录里、记录里没有的文件 —— 必须被拒。
 */
const { mkdirSync, mkdtempSync, writeFileSync } = await import('node:fs');

describe('readOpenedFile', () => {
  const dir = mkdtempSync(join(tmpdir(), 'opened-file-'));
  const report = join(dir, 'report.html');
  const other = join(dir, 'secret.txt');
  writeFileSync(report, '<h1>汇报</h1>');
  writeFileSync(other, 'not for the phone');

  beforeEach(() => {
    openedOutputs.clear();
    notificationFiles.clear();
  });

  it('打开过的文件:按块读出原字节', async () => {
    openedOutputs.set('conv-1', [{ kind: 'file', path: report }]);
    const result = await service.readOpenedFile({ conversationId: 'conv-1', path: report, offset: 0, length: 1024 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Buffer.from(result.value.data, 'base64').toString('utf8')).toBe('<h1>汇报</h1>');
    expect(result.value.size).toBe(Buffer.byteLength('<h1>汇报</h1>'));
  });

  it('记录里没打开过的文件:拒,哪怕它就在同一个目录里;别的会话打开过的也不算', async () => {
    openedOutputs.set('conv-1', [{ kind: 'file', path: report }]);
    openedOutputs.set('conv-2', [{ kind: 'file', path: other }]);
    const result = await service.readOpenedFile({ conversationId: 'conv-1', path: other, offset: 0, length: 1024 });
    expect(result).toMatchObject({ ok: false, error: { code: 'not_opened' } });
  });

  it('reads the snapshot actually attached to this native notification and rejects another session or neighboring file', async () => {
    notificationFiles.set('conv-1', [report]);
    const result = await service.readOpenedFile({ conversationId: 'conv-1', path: report, offset: 0, length: 1024 });
    expect(result.ok && Buffer.from(result.value.data, 'base64').toString('utf8')).toBe('<h1>汇报</h1>');
    expect(await service.readOpenedFile({ conversationId: 'conv-2', path: report, offset: 0, length: 1024 })).toMatchObject({ ok: false, error: { code: 'not_opened' } });
    expect(await service.readOpenedFile({ conversationId: 'conv-1', path: other, offset: 0, length: 1024 })).toMatchObject({ ok: false, error: { code: 'not_opened' } });
  });

  it('a picture the agent saved in the file store and opened is read though no working copy holds it; its neighbour is not', async () => {
    const store = join(dir, 'gugu-home', 'file-store', 'bac4eb');
    mkdirSync(store, { recursive: true });
    const picture = join(store, 'image-bac4ebf54d60.jpeg');
    const neighbour = join(store, 'image-0000000000aa.jpeg');
    writeFileSync(picture, 'jpeg');
    writeFileSync(neighbour, 'jpeg');
    openedOutputs.set('conv-1', [{ kind: 'file', path: picture }]);
    const result = await service.readOpenedFile({ conversationId: 'conv-1', path: picture, offset: 0, length: 1024 });
    expect(result.ok && Buffer.from(result.value.data, 'base64').toString('utf8')).toBe('jpeg');
    expect(await service.readOpenedFile({ conversationId: 'conv-1', path: neighbour, offset: 0, length: 1024 })).toMatchObject({ ok: false, error: { code: 'not_opened' } });
  });

  it('打开过、后来被删了:如实说文件不在了', async () => {
    const gone = join(dir, 'gone.html');
    openedOutputs.set('conv-1', [{ kind: 'file', path: gone }]);
    const result = await service.readOpenedFile({ conversationId: 'conv-1', path: gone, offset: 0, length: 1024 });
    expect(result).toMatchObject({ ok: false, error: { code: 'file_missing' } });
  });

  it('打开的是一个目录:不读', async () => {
    openedOutputs.set('conv-1', [{ kind: 'file', path: dir }]);
    const result = await service.readOpenedFile({ conversationId: 'conv-1', path: dir, offset: 0, length: 1024 });
    expect(result).toMatchObject({ ok: false, error: { code: 'not_a_file' } });
  });
});


it('advertises end-to-end native input identity only for the ACP host contract', async () => {
  state.rows = [row({ id: 'identity-acp', runtime: 'acp' }), row({ id: 'identity-pty', runtime: 'pty' })];
  const { sessions } = await service.listSessions();
  expect(sessions.find(session => session.conversationId === 'identity-acp')).toMatchObject({ nativeInputVersion: 2, nativeInputIdentity: true });
  expect(sessions.find(session => session.conversationId === 'identity-pty')).not.toHaveProperty('nativeInputIdentity');
});
