import type {
  AcpSetModelOptionError,
  AdapterExit,
  AgentState,
  InvalidStateError,
  NormalizedEvent,
  PromptDraft,
  SessionCommandDefinition,
  SessionConfigState,
  SessionFailure,
  SessionNoticeCode,
  SessionPlans,
  SessionState,
  SessionUsage,
  TerminalState,
  TranscriptTurn,
} from '@gugu/session-core/acp';
import type { HistoryCursor } from '@gugu/session-core/acp/client';
import type { Lease, Result } from '@gugu/session-shared';
import type { PooledAcpProcess } from '../connection/source';
import type { SessionCell } from '../session/cell';
import type { LiveSettingApplyResult } from '../session/cell-deps';
import type { SessionLiveModels } from '../state/live-models';
import type { IdleCompaction } from './idle-compaction';
import type { AcpStartInput } from './types';

/**
 * 启动期的一次降级：会话照常开，但有一件事必须告诉用户
 * （spec `session-always-openable`）。会话 ready 之后落成转录里的一行。
 */
export type StartupNotice = {
  code: SessionNoticeCode;
  detail: string;
  /** What the harness says it means (`IAcpBehavior.explainError`): a session-catalog key the row translates. */
  explanation?: { key: string; params?: Record<string, string> };
  effectiveValue?: string;
  requestedValue?: string;
};

export type StartupSettingDimension = 'model' | 'effort' | 'fast';

export interface SessionRecordBase {
  closing?: boolean;
  /** Set while the record is still starting: `onProcessClosed` has no route to it yet. */
  startupProcessExit?: AdapterExit;
  idleCompaction?: IdleCompaction;
  input: AcpStartInput;
  cell: SessionCell;
  live: SessionLiveModels;
  /**
   * 这条会话名下的子智能体会话号(#5117)。谈成 `clientCapabilities.subagents` 后,子智能体
   * 的输出**改写了 sessionId** 发在它自己的会话上;这些会话号路由回本会话,进 cell 时裹成
   * `subagent_stream`,❌ 不当成本会话自己的事件(那会把 cell 的 acpSessionId 改成子会话号,
   * 之后 prompt/cancel 全打到一个不存在的会话上)。
  */
  childProviderSessionIds: Set<string>;
  /**
   * 此刻 cell 正在回放 `session/load` 推回来的历史(#5381)。
   *
   * 由 begin/endReplay 的调用方(也就是本类)持有,❌ 不去问状态机的 phase:`endReplay()` 是
   * **先**把状态机切出 replaying、**后**才发 transcript 变更的,那一刻问 phase 会把重放回来的
   * 最后一回合报成刚发生的。
   */
  replaying: boolean;
  latestConfigReport?: number;
  /**
   * 会话还在起的时候宿主送来的通知(见 `announce`)。cell 在 ready 之前不收事件,所以先存在这里,
   * 在启动期降级通知的**同一个落点**画出来 —— ❌ 不另找一个时机。
   */
  announcedNotices: StartupNotice[];
  /**
   * #6552 会话还在起的时候用户选的模型 / 强度。启动在 `session/new` 之后本来就要设这两维
   * (新建会话设记录里的值,见 `applyInitialModel` / `applyInitialEffort`);这里有值,那一步设的就是它。
   * 某一维那一步一旦开始,就进 `startupSettingsSealed`,之后再来的选择照活会话处理。
   */
  startupSettings: Partial<Record<StartupSettingDimension, string>>;
  startupSettingsSealed: Set<StartupSettingDimension>;
  /** 启动那一步对上面这些值的应答,交还给等着的那次 `setConfigOption`。 */
  startupSettingOutcomes: Partial<
    Record<StartupSettingDimension, Result<LiveSettingApplyResult, AcpSetModelOptionError>>
  >;
  /**
   * 上一次推给主进程时的已提交回合列表(引用)。长度是水位;逐轮比引用就知道哪几轮被 reducer 改过 ——
   * reducer 改一轮就换掉那一轮的对象,没改的原样保留(#6582)。
   */
  emittedTurns: readonly TranscriptTurn[];
  /**
   * 本条记录以 `live` 推出去、因而确定由它落过盘的回合 id。修订只对这些回合成立:运行时回合 id
   * 每次重开都从 0 重数,重放推回来的那几轮可能根本没落盘(库里已有更早的整段),按 id 去库里找
   * 会命中上一次会话的另一轮(#6191 评审)。
   */
  liveTurnIds: Set<string>;
  /** 这一家自己报的最后一张命令表(见 `IAcpBehavior.discoverCommands`)。未到 = undefined。 */
  providerCommands?: readonly SessionCommandDefinition[];
  /** 宿主按这一家的目录约定补出来的命令;合并时同名让位给 `providerCommands`。 */
  supplementalCommands?: readonly SessionCommandDefinition[];
  queuePersistenceError: unknown | null;
  queuePersistenceFailure: () => Result<never, InvalidStateError> | null;
  /**
   * 流式正文的显示节拍(见 `publishOnTick`):这一拍还没过完 = 计时器在;这一拍里有没发出去的正文 = `transcriptPending`。
   */
  transcriptTick: ReturnType<typeof setTimeout> | null;
  transcriptPending: boolean;
  lastSynced: {
    sessionState?: SessionState;
    config?: SessionConfigState;
    usage?: SessionUsage | null;
    plan?: SessionPlans | null;
    agents?: AgentState[];
    activeTurn?: TranscriptTurn | null;
    draft?: PromptDraft | null;
    terminals?: TerminalState[];
    terminalChunks?: TerminalState[];
  };
}

export type SessionRecord = SessionRecordBase & (
  | { phase: 'starting'; processKey?: string; connectionLease?: Lease<PooledAcpProcess> }
  | { phase: 'ready'; processKey: string; connectionLease: Lease<PooledAcpProcess> }
  | { phase: 'lost'; processKey: string; connectionLease: Lease<PooledAcpProcess>; loss: SessionFailure }
);

export interface HistoryPage {
  turns: TranscriptTurn[];
  nextCursor: number | null;
  /** 此刻的改动游标:下一次带着它问 `changedSince`,只拿这之后新增或改过的回合(@@@history-change-cursor)。 */
  cursor: HistoryCursor;
  reset: boolean;
  /** 此刻已提交的回合数:比手里的少 = 有回合被拿掉了(回退 / 分叉)。 */
  count: number;
}

/** SDK callbacks need not run in the order their reports reached this process. */
export function acceptConfigReport(record: SessionRecord, report: object): boolean {
  const order = record.connectionLease?.value.agent.configReportOrder?.get(report);
  if (order === undefined) return true;
  if (record.latestConfigReport !== undefined && order <= record.latestConfigReport) return false;
  record.latestConfigReport = order;
  return true;
}

// Child reports and ordinary transcript events must never advance the parent configuration.
export function acceptSessionUpdate(record: SessionRecord, event: NormalizedEvent, fromChildSession: boolean): boolean {
  return fromChildSession || (event.kind !== 'config' && event.kind !== 'mode_selected' && event.kind !== 'modes_state')
    || acceptConfigReport(record, event);
}
