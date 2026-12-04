import { displayWindowState, type DisplayTurnControl } from './display-state';
import { DISPLAY_INDEX_BATCH_KEYS, type DisplayHead, type DisplayIndex, type DisplayTailState, type DisplayTurn } from './display-contract';
import { endedTurnIds, recordHolds, sameTurnAs, turnIds, withDrawnTurns, type DrawnTurn } from './runtime-turn';
import { withJournalTurns } from './journal-turns';
import { HOST_PROMPT_HASH } from '../acp/native-prompt-key';
import type { PromptTurn } from '../acp/native-prompt';
import { HostPrompts, type HostPromptReceipts, type PromptTurnReceipts, type TurnHandover } from './host-prompts';
import type { TerminalState } from '../acp/models/terminals';
import type { SessionFailure } from '../acp/models/session';
import type { SessionLiveReply } from './live-reply';
import { applyHostTurnEnd, type HostTurnEnds, type HostTurnEnd } from './host-turn-end';
import type { NormalizedEvent } from '../acp/reducer/normalized-event';

import type { QueuedPrompt } from '../acp/models/prompt';
import { matchesHeld, toolCallName, type ToolImage, type ToolImageRef, type ToolOutputRecord } from '../acp/models/turns/tool-calls';
import type { TranscriptItem, TranscriptTurn, TranscriptTurnOutcome } from '../acp/models/turns/turn';
import { RECENT_ACTION_MAX_ENTRIES, RECENT_ACTION_WINDOW_MS, recentActionName } from '../acp/recent-actions';
import { AcpTranscriptParser } from '../acp/reducer';
import { upstreamSaid } from '../acp/upstream-said';
import { redactSecrets } from '@gugu/session-shared/logger';
import type { ParserState } from '../acp/reducer/reducer';
import type { TurnStart,
  PendingRequest,
  RecordBoundary,
  RecordCursor,
  RecordEntry,
  RecordImageRef,
  RecordResetReason,
  SessionRecordResume,
  SessionRecordSource,
  SessionTimeline,
  SettleResult,
  Settlement,
  TimelineAfterResult,
  TimelineBatch,
  TimelineOlderResult,
  TimelineSnapshot,
  TimelineSubagent,
  TimelineRuntime,
  RuntimeReading,
  TimelineFailure,
  TurnPatch
} from './contract';
import { TIMELINE_SUBAGENT_STEPS, TIMELINE_SUBAGENT_TEXT } from './contract';

type PublishedSubagent = {
  source: readonly ToolNode[];
  steps: Map<string, { step: ToolNode; seq: number }>;
  output: string | undefined;
  reasoning: string | undefined;
  /** The publish in which its text last changed. */
  textSeq: number;
};
const NO_STEPS: readonly ToolNode[] = [];
import { questionAnswered, readQuestion } from './sources/question-tools';
import { readElidedPicture } from './sources/picture-elider';
import { SESSION_PLAN_ID } from '../acp/models/plan';
import type { ToolNode } from '../acp/models/turns/tool-calls';

/**
 * 一条已经折算好的时间线的存档。
 *
 * 存在的理由：打开一条会话时，机器要把整份记录从头折算一遍才答得出「最近 20 轮是什么」——
 * 一份 18MB 的 claude 记录实测 1713ms，而手机上冷开一次总共才 3.5 秒左右，这一项是最大的。
 * 把折算结果存下来，下次只读文件新长出来的那一段，这一项就从 1.7 秒掉到几十毫秒。
 *
 * ⚠️ 这是**内部存档**，不是对外契约：字段变了就升 `version`，版本对不上一律整份重放。
 * 存档只是一条更快的捷径，❌ 任何一处对不上都必须能安全地退回「从头读」——
 * 接错了拼出来的是一份缺了中间的时间线，而那种缺失不报错、和"读得慢"在界面上分不出来。
 */
// 10: turns take the runtime's names (`@@@turn-identity`); Claude's compactions and `/compact` turns are read.
export const TIMELINE_ARCHIVE_VERSION = 10;

export type TimelineArchive = {
  readonly version: number;
  /** Total native transcript bytes consumed, including children; absent in legacy caches. */
  readonly sourceBytes?: number;
  /** 记录源自己的续读点（含它的身份指纹）。 */
  readonly resume: SessionRecordResume;
  readonly epoch: string;
  readonly seq: number;
  readonly lastAt: number | null;
  readonly lastBoundaryMessageId: string | null;
  /** reducer 的整份内部状态。 */
  readonly parser: ParserState;
  readonly seenKeys: readonly string[];
  readonly settlements: readonly Settlement[];
  readonly settlementSeq: readonly (readonly [string, number])[];
  readonly removed: readonly (readonly [string, number])[];
  readonly recentActions: readonly RecentActionEntry[];
  /** Cached publication indexes avoid publishing unchanged items again after the initial snapshot. */
  readonly published: readonly TurnPublishArchive[];
  /**
   * 工具图只存位置(#980):条目 id → 它每一张图在记录里的原文位置,与那一条的 `imageRefs` 一一对齐。
   * 这些条目在上面的 `parser` 里没有 `images`、只有 `imageRefs`(与传输投影同一个形状)。原先图随存档存原样:存档 72–96%
   * 是 base64,一份 545MB 的 codex 记录折出 108MB 的存档,超上限存不下。Nothing reads the pictures back by these places any
   * more (tool pictures are not drawn); they stay so the archive format does not change.
   */
  readonly images: readonly (readonly [string, readonly (RecordImageRef | null)[]])[];
};

export type TurnPublishArchive = {
  readonly turnId: string;
  readonly metaSeq: number;
  readonly orderSeq: number;
  readonly touchedSeq: number;
  readonly items: readonly (readonly [string, number])[];
};

/** A record event for a turn already stored (`beforeEntries`), folded in record order as if that turn were still held. */
export type DisplayStoredEvent = {
  readonly entry: RecordEntry;
  /** The stored turn as it is now: an earlier event of the same block may have revised it. */
  row(): DisplayTurn;
  revised(turn: TranscriptTurn, control: DisplayTurnControl): void;
};

export type SessionTimelineDeps = {
  /** Display writing applies backpressure at complete decoded input blocks, never ahead of their entries. */
  display?: {
    index: DisplayIndex;
    initial?: { head: DisplayHead; turns: readonly DisplayTurn[] };
    replayNames?: ReadonlyMap<string, PromptTurn>;
    beforeEntries?(timeline: SessionTimeline, entries: RecordEntry[]): Promise<Array<RecordEntry | DisplayStoredEvent>>;
    applied?(timeline: SessionTimeline): void;
    checkpoint?(timeline: SessionTimeline): Promise<void>;
    journal?: {
      entries(entries: readonly RecordEntry[]): void;
      reset(): void;
      resume(): SessionRecordResume | undefined;
      checkpoint(timeline: SessionTimeline): Promise<void>;
    };
  };
  readRecordImage?: (ref: RecordImageRef) => Promise<string | null>;
  onError?: (error: unknown) => void;
  /** 进 reducer 的 turn id 前缀。同一份记录用同一个值，turn id 才在重开之间稳定。 */
  sessionId: string;
  /** Durable host engine ends supplement missing native boundaries, shared by snapshots and live deltas. */
  hostTurnEnds?: HostTurnEnds;
  /** 默认快照取多少轮。 */
  defaultLimit?: number;
  now?: () => number;
  /** 换代号。默认单调计数，测试里可以钉死。 */
  newEpoch?: () => string;
  /**
   * 上一次的存档。给了就先装回来、再只读增量；装不上（版本/指纹/续读点任一对不上）
   * 就当没给过，整份重放 —— 那只是慢，不是错。
   */
  archive?: TimelineArchive | null;
  /**
   * 这条会话里记录认出来的提问(AskUserQuestion)宿主能不能代答 —— 宿主按腿与这家的声明算好传进来;
   * 能 ⇒ 提问结算带上整份 `questions`(契约里「有 questions 就能代答」)。
   */
  answerableQuestions?: boolean;
  /** Gugu's journal of this session (`sources/gugu-journal.ts`): its whole turns go among the record's by start time. */
  journal?: SessionRecordSource | null;
  /** What the person sent with the prompts the record holds as sent natively (`host-prompts.ts`), kept by the host. */
  hostPrompts?: HostPromptReceipts;
  /** Which turn each prompt the host sent was sent in (`@@@turn-identity`), kept by the host with its receipt. */
  promptTurns?: PromptTurnReceipts;
  /**
   * A running turn gave way to the record's copy of it (`@@@turn-identity`): `kept` when the copy took the runtime's name;
   * else why it kept the record's own, and that turn's rows are drawn again. The host counts each and logs the misses.
   */
  onTurnHandedOver?: (outcome: TurnHandover) => void;
  /** Called after every applied batch, including the initial read (before `createSessionTimeline` returns). A fill drains here. */
  onApplied?: (timeline: SessionTimeline) => void;
  /** Where the source starts when no archive is restored (a fill from the tail, `SessionRecordSource.startingAt`). */
  resume?: SessionRecordResume | null;
  /** With `resume`: the index of the turn it starts at among the whole record's, so turn ids are the whole read's. */
  turnIndexBase?: number;
  /** With `resume`: the timeline state a whole read had where it starts (`TurnStart.timeline`). */
  carried?: unknown;
};

/**
 * 快照默认取最近多少轮。50 → 20（#3566 审计）：快照是整轮不裁的，一条中等会话 50 轮就是
 * 78KB 一包，而打开会话的首屏只需要最近几轮，更早的走 `getOlder` 懒加载。
 */
const DEFAULT_LIMIT = 20;

/**
 * 世代号（epoch）必须在**进程之间**也不重复。
 *
 * 原来的默认值是每个实例自己从 1 数（`e1`），而生产路径从不注入别的生成器 ⇒ 宿主重启后
 * 新开的时间线还叫 `e1`。手机拿着上一条命的游标来续，`epoch !== this.epochValue` 判不出来，
 * `cursor.seq > this.seq` 又常常不成立（新实例整份读完只发一次、seq=1，而手机第一次打开一条
 * 会话时游标恰恰就是 seq=1）⇒ 宿主认为「可以续」，只回它自己 seq=1 之后的那点东西，
 * 手机把它并进手里那两轮，**静默**拼出一份缺了中间几十轮的时间线。
 * 实测：会话从 1 轮长到 41 轮、桌面重启后手机重连，手机手里只有 2 轮、缺 39 轮，全程无提示。
 *
 * 计数器也必须是**模块级**的：同进程内空闲拆除（IDLE_DISPOSE_MS）后重开同一条会话，
 * 实例级计数器同样会再给出一个 `1`。
 */
const EPOCH_RUN_ID = `${Date.now().toString(36)}${epochRandomSuffix()}`;
let epochCounter = 0;

function epochRandomSuffix(): string {
  const webCrypto = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (webCrypto?.randomUUID) return webCrypto.randomUUID().slice(0, 8);
  return Math.random().toString(36).slice(2, 10);
}

function defaultNewEpoch(): string {
  epochCounter += 1;
  return `${EPOCH_RUN_ID}-${epochCounter}`;
}

/**
 * 记录源 → `SessionTimeline`。
 *
 * 返回 Promise 是**故意**的：契约要求 `start()` 返回时首轮读取已完成，而定位不到文件要
 * 响亮地失败。把这件事藏在同步构造函数后面，调用方拿到的就是一条"看起来正常、其实是空的"
 * 时间线 —— 那正是最难查的一类假象。
 */
export async function createSessionTimeline(
  source: SessionRecordSource,
  deps: SessionTimelineDeps
): Promise<SessionTimeline> {
  const timeline = new RecordTimeline(source, deps);
  try { await timeline.begin(); } catch (error) { timeline.dispose(); throw error; }
  return timeline;
}

function* unseenDisplayEntries(entries: readonly RecordEntry[], index: DisplayIndex) {
  for (let at = 0; at < entries.length; at += DISPLAY_INDEX_BATCH_KEYS) {
    const batch = entries.slice(at, at + DISPLAY_INDEX_BATCH_KEYS);
    const seen = new Set(index.getMany('seenEntries', batch.map(entry => entry.key)).keys());
    for (const entry of batch) {
      if (seen.has(entry.key)) continue;
      index.set('seenEntries', entry.key, '1');
      seen.add(entry.key);
      yield entry;
    }
  }
}

type Subscriber = {
  cursor: RecordCursor;
  listener: (result: TimelineAfterResult) => void;
  /** Merges terminals by id: batches carry only the changed ones (`TimelineBatch.terminalIds`). */
  terminalPatch: boolean;
};

type PublishedItem = { item: TranscriptItem; seq: number };
/**
 * 上一次发布出去的一轮，按**条目**记版本：每条条目各有自己的 seq（最后一次变化的发布序号），
 * 轮的元信息（seq/initiator/startedAt/endedAt/outcome）与条目顺序也各记一个 seq。
 * `batchAfter(seq)` 据此只挑出比游标新的那几条 —— 这就是「按条目增量」的全部机关。
 */
type PublishedTurn = {
  turn: TranscriptTurn;
  metaSeq: number;
  orderSeq: number;
  items: Map<string, PublishedItem>;
  /** 上面几个 seq 里最大的那个：这一轮最后一次有任何变化的发布序号。 */
  touchedSeq: number;
};
type RecentActionEntry = { id: string; name: string; at: number };
type QueuedPromptText = Pick<QueuedPrompt, 'id' | 'text' | 'queueEdit' | 'clientMessageId'>;

/** What a fill's turn start carries of the timeline (`TurnStart.timeline`): all but the turns, as before that turn. */
type CarriedState = { parser: ParserState; lastBoundaryMessageId: string | null; lastAt: number | null };

class RecordTimeline implements SessionTimeline {
  private readonly now: () => number;
  private readonly newEpoch: () => string;
  private readonly defaultLimit: number;

  private epochValue: string;
  private seq = 0;

  private parser: AcpTranscriptParser;
  private seenKeys = new Set<string>();
  /** 上一次发布出去的每一轮，按 id。用来判"这一轮到底变了没有"。 */
  private published = new Map<string, PublishedTurn>();
  private displayRevisions = new Map<string, PublishedTurn>();
  /**
   * Running subagents' calls as last published, by launch card (#2500). `source` is the registry's step list the
   * entry was built from: the reducer keeps the list and each untouched step by identity, so an unchanged subagent
   * costs one comparison and a changed one marks only the steps that are new objects.
   */
  private publishedSteps = new Map<string, PublishedSubagent>();
  private removed = new Map<string, number>();
  private settlements = new Map<string, Settlement>();
  /**
   * 提问还没带上题目的那几条:itemId → 工具名。有的记录源先报一条参数为空的 tool_call、参数随后面的
   * tool_call_update 才到(opencode:`decodeTool`「Pending starts with empty input」),题目要在那时补上。
   */
  private questionsAwaitingInput = new Map<string, string>();
  private settlementSeq = new Map<string, number>();
  private dirtySettlements = new Set<string>();
  /**
   * 由 `syncPendingRequests` 报进来的那些 itemId。
   *
   * 必须单独记：撤销一条「宿主报过、这次没报」的待结算是对的，撤销一条记录里认出来的提问项
   * 却是错的 —— 活运行时压根不供给它们，「不在名单里」对它们不是一个信号。
   * 两者混在同一张表里就分不出来了。
   */
  private liveItemIds = new Set<string>();
  /** 排队提示：宿主从 ACP 运行时同步来的那份（`syncQueuedPrompts`）。与记录换代无关。 */
  private queued: QueuedPromptText[] = [];
  private queuedDirty = false;
  private liveReply: SessionLiveReply | null = null;
  /** The runtime's turn in progress (`syncActiveTurn`): live like the rest of the side channels, never archived. */
  private runtimeTurn: TranscriptTurn | null = null;
  /** The turns that had ended when the runtime's turn started: none of them is a copy of it (`withoutCopiesOf`). */
  private endedBeforeRuntime: ReadonlySet<string> = new Set();
  /** Every turn the record held when the runtime's turn started: none of them is it (`DrawnTurn.existed`). */
  private heldBeforeRuntime: ReadonlySet<string> = new Set();
  /** The runtime's own state of the session (`syncRuntime`); null when no runtime reports on it. Never archived. */
  private runtimeState: Omit<TimelineRuntime, 'activeTurnId'> | null = null;
  private runtimeDirty = false;
  /**
   * The runtime's turns that ended before the record held them (`recordHolds`), oldest first: each is shown until the
   * record does, so a turn never leaves the timeline between its runtime letting go and its record being read.
   */
  private heldTurns: Array<DrawnTurn & { readToNow: boolean }> = [];
  /**
   * For each turn the record took over from the runtime, its items as the runtime numbered them, by the record's id
   * for the same item (`handOver`): a record that numbers its own lines keeps the runtime's ids for them, so a row
   * the runtime drew is not drawn again when the record's copy takes its place.
   */
  private adoptedIds = new Map<string, Map<string, string>>();
  private adoptedTurns = new WeakMap<TranscriptTurn, TranscriptTurn>();
  /** The journal's turns by key, in journal order; read again with the journal, never archived. */
  private journalTurns = new Map<string, { turn: TranscriptTurn; recorded: boolean }>();
  /** Only the bounded visible suffix of the committed mixed display order. */
  private displayJournalTurns: readonly TranscriptTurn[] | null = null;
  private joinedNativeTurns = false;
  private liveReplyDirty = false;
  private terminals: readonly TerminalState[] = [];
  private terminalsDirty = false;
  /** Per terminal: its published JSON and the seq it last changed at; the order of ids, and the seq it last changed at. */
  private publishedTerminals = new Map<string, { json: string; seq: number }>();
  private terminalOrder = '';
  private terminalOrderSeq = 0;
  private liveReplyTimer: ReturnType<typeof setTimeout> | null = null;
  private subscribers = new Set<Subscriber>();
  /** 最近一条记录的 provider 时钟。没有时钟的记录跟着上一条走，❌ 别拿 Date.now() 冒充。 */
  private lastAt: number | null = null;
  private lastBoundaryMessageId: string | null = null;
  /** Per-tool timestamps collected from the same records that feed the transcript reducer. */
  private recentActionEntries = new Map<string, RecentActionEntry>();
  /** Every action already timed: one pruned from the entries above must not come back with a later time. */
  private recentActionSeen = new Set<string>();
  /**
   * 读进来的工具图在记录里的原文位置,按图的 base64 认 —— reducer 折条目时拷的是对象,这串字本身不复制,
   * 存档时拿条目上的图就查得到。只给存档用。
   */
  private imageOrigins = new Map<string, RecordImageRef>();
  /** Where each large tool output was read from, by tool call: the display file keeps only this for a settled tool. */
  private outputOrigins = new Map<string, ToolOutputRecord>();
  /** A settled turn's items with large outputs left in the record, by the items they came from: unchanged turns stay unchanged. */
  private outputProjections = new WeakMap<readonly TranscriptItem[], TranscriptItem[]>();
  /** 存档装回来、图只剩位置的那些工具条目:条目 id → 每一张图的位置(与条目的 `imageRefs` 对齐)。 */
  private readonly displayBodyItems = new WeakMap<readonly TranscriptItem[], { items: TranscriptItem[]; nativePromptItems: number[] }>();
  private readonly storedNativeItems: Set<string>;
  private readonly storedTurns: Set<string>;
  private readonly storedNativeTurns: Map<string, readonly string[]>;
  private archivedImages = new Map<string, readonly (RecordImageRef | null)[]>();
  /** 这一代是被什么换掉的。拿旧 epoch 游标来续的人要看到真原因，不是笼统的 epoch_changed。 */
  private lastResetReason: RecordResetReason | null = null;
  private needsPublish = false;
  private suspended = false;
  private resetTimer: ReturnType<typeof setTimeout> | number | null = null;
  private disposed = false;
  private stopHostTurnEnds: (() => void) | undefined;
  private hostEnds: readonly HostTurnEnd[] = [];
  private hostEnded = new WeakMap<TranscriptTurn, TranscriptTurn>();
  private readonly sent: HostPrompts;
  private placed = new WeakMap<TranscriptTurn, TranscriptTurn>();
  /** Turns handed out by `drainSettled`, and the ids of what they own. */
  private retainedFrom = 0;
  /** Record position of each held turn's first entry (committed, then active), for a fill's cursor. */
  private turnStarts: Array<TurnStart | null> = [];
  private readonly itemOwnerKeys = new WeakMap<TranscriptItem, readonly string[]>();
  /** Display ids of the turns the parser holds, as of the last `displaySlice` (a block never cuts the window). */
  private heldRows = new Set<string>();
  private prunedOwners = new Set<string>();
  private prunedDrops = 0;
  private resets = 0;

  constructor(
    private readonly source: SessionRecordSource,
    private readonly deps: SessionTimelineDeps
  ) {
    this.now = deps.now ?? (() => Date.now());
    this.newEpoch = deps.newEpoch ?? defaultNewEpoch;
    this.defaultLimit = deps.defaultLimit ?? DEFAULT_LIMIT;
    this.epochValue = this.newEpoch();
    this.parser = new AcpTranscriptParser({ sessionId: deps.sessionId });
    this.hostEnds = deps.hostTurnEnds?.read() ?? [];
    const prior = deps.display?.initial?.turns;
    this.storedNativeItems = new Set(prior?.flatMap(row => row.nativePromptItems?.map(at => row.turn.items[at]!.id) ?? []));
    this.storedTurns = new Set(prior?.flatMap(row => (row.control as DisplayTurnControl | undefined)?.active ? [] : [row.turn.id]));
    this.storedNativeTurns = new Map(prior?.flatMap(row => row.nativeTurnIds ? [[row.turn.id, row.nativeTurnIds] as const] : []));
    this.sent = new HostPrompts(deps.hostPrompts, deps.promptTurns, deps.display && {
      nativeItems: this.storedNativeItems, publishedTurns: this.storedTurns, replayNames: deps.display.replayNames,
    });
  }

  async begin(): Promise<void> {
    // 整份读会分几十批进来。每批都发布一次只会把 seq 冲到几十，
    // 而那几十步没有任何订阅者看得到 —— 首轮统一算一次。
    this.suspended = true;
    const initial = this.deps.display?.initial;
    const archive = initial ? displayWindowState(initial.head, initial.turns, TIMELINE_ARCHIVE_VERSION) : this.deps.archive;
    const restored = archive != null && this.restoreArchive(archive);
    if (restored && initial) {
      this.retainedFrom = initial.turns[0]?.turn.seq ?? initial.head.turnCount;
      this.parser.setTurnIndexBase(this.retainedFrom);
      this.turnStarts = initial.turns.map(row => row.start);
      this.heldRows = new Set(initial.turns.map(row => row.turn.id));
      this.joinedNativeTurns = initial.head.state.joinedNativeTurns === true;
    }
    if (!restored && this.deps.resume && this.deps.turnIndexBase) {
      this.retainedFrom = this.deps.turnIndexBase;
      this.parser.setTurnIndexBase(this.retainedFrom);
    }
    if (!restored && this.deps.resume && this.deps.carried) {
      const carried = this.deps.carried as CarriedState;
      this.parser.restoreState(carried.parser);
      this.lastBoundaryMessageId = carried.lastBoundaryMessageId;
      this.lastAt = carried.lastAt;
    }
    try {
      await this.source.start(
        {
          onEntries: (entries) => this.deps.display ? this.applyDisplay(entries) : this.apply(entries),
          onCheckpoint: () => this.deps.display?.checkpoint?.(this),
          onReset: (reason) => this.reset(reason),
          onError: (error) => this.deps.onError?.(error),
        },
        restored ? archive.resume : this.deps.resume ?? undefined
      );
      const journal = this.deps.display?.journal;
      await this.deps.journal?.start({
        onEntries: (entries) => this.applyJournal(entries),
        onCheckpoint: () => this.suspended ? undefined : journal?.checkpoint(this),
        onReset: () => {
          if (journal) journal.reset();
          else {
            this.journalTurns.clear();
            this.needsPublish = true;
            this.publish();
          }
        },
        onError: error => this.deps.onError?.(error),
      }, journal?.resume());
    } finally {
      this.suspended = false;
    }
    // Register only after a successful read, and refresh any boundary recorded during that read.
    const hostEnds = this.deps.hostTurnEnds;
    this.hostEnds = hostEnds?.read() ?? [];
    this.hostEnded = new WeakMap();
    this.stopHostTurnEnds = hostEnds?.subscribe(() => {
      this.hostEnds = hostEnds.read();
      this.hostEnded = new WeakMap();
      this.publish();
    });
    this.publish();
  }

  /**
   * 把存档装回来。返回 false = 没装（外面据此照常整份重读）。
   *
   * 只做版本判断这一层：续读点还成不成立由记录源自己核（它才知道自己那份记录长什么样），
   * 核不过它会自己整份重读，而那时我们手里这份装回来的状态就是错的 ——
   * 所以源一旦报 `onReset`，`reset()` 会把这里装的东西整份清掉，这条链是闭合的。
   */
  private restoreArchive(archive: TimelineArchive): boolean {
    if (archive.version !== TIMELINE_ARCHIVE_VERSION) return false;
    this.parser.restoreState(archive.parser);
    // Keep this publisher's fresh epoch: an archive can predate frames already seen by a client.
    this.seq = archive.seq;
    this.lastAt = archive.lastAt;
    this.lastBoundaryMessageId = archive.lastBoundaryMessageId;
    this.seenKeys = new Set(archive.seenKeys);
    this.settlements = new Map(archive.settlements.map((one) => [one.itemId, one]));
    this.settlementSeq = new Map(archive.settlementSeq);
    this.removed = new Map(archive.removed);
    this.recentActionEntries = new Map(archive.recentActions.map((one) => [one.id, one]));
    this.recentActionSeen = new Set();
    for (const turn of archive.parser.transcript.committed) forEachAction(turn.items, (item) => this.recentActionSeen.add(item.id));
    forEachAction(archive.parser.transcript.active?.items ?? [], (item) => this.recentActionSeen.add(item.id));
    this.archivedImages = new Map(archive.images);
    // 存档只存 seq;比对「这一轮变了没有」按当前的轮在发布时现算(见 publish)。
    this.published = new Map();
    this.publishedSteps = new Map();
    const byId = new Map(this.currentTurns().map((turn) => [turn.id, turn]));
    for (const entry of archive.published) {
      const turn = byId.get(entry.turnId);
      if (!turn) continue;
      const seqById = new Map(entry.items.map(([id, at]) => [id, at]));
      const items = new Map<string, PublishedItem>();
      for (const item of turn.items) {
        // 存档里没有的条目只可能来自版本漂移；给它当前 seq，宁可多发一次也不少发。
        items.set(item.id, { item, seq: seqById.get(item.id) ?? entry.touchedSeq });
      }
      this.published.set(turn.id, {
        turn,
        metaSeq: entry.metaSeq,
        orderSeq: entry.orderSeq,
        items,
        touchedSeq: entry.touchedSeq
      });
    }
    // 活审批不进存档：它是**此刻**运行时里等着的那些，宿主起来后会整份同步一次。
    // 存了反而危险 —— 「这次没报 ⇒ 撤销」会在宿主还没同步时对着一份陈年名单开火。
    this.liveItemIds = new Set();
    return true;
  }

  /**
   * 交出此刻的存档。返回 null = 这条时间线不能存（记录源不支持续读，或此刻续读点取不到）。
   */
  async archive(): Promise<TimelineArchive | null> {
    if (this.disposed) return null;
    // Each source debits the record bytes it has read, so the archive says how much record it covers.
    const budget = { remainingBytes: Number.MAX_SAFE_INTEGER };
    const resume = await this.source.resumePoint?.(budget);
    if (!resume) return null;
    const { parser, images } = this.parserForArchive();
    const published = Array.from(this.published, ([turnId, { metaSeq, orderSeq, touchedSeq, items }]) => ({
      turnId, metaSeq, orderSeq, touchedSeq,
      items: Array.from(items, ([id, { seq }]) => [id, seq] as const),
    }));
    return {
      version: TIMELINE_ARCHIVE_VERSION,
      sourceBytes: Number.MAX_SAFE_INTEGER - budget.remainingBytes,
      resume,
      epoch: this.epochValue,
      seq: this.seq,
      lastAt: this.lastAt,
      lastBoundaryMessageId: this.lastBoundaryMessageId,
      parser,
      seenKeys: [...this.seenKeys],
      settlements: [...this.settlements.values()],
      settlementSeq: [...this.settlementSeq],
      removed: [...this.removed],
      recentActions: [...this.recentActionEntries.values()],
      published,
      images
    };
  }

  /**
   * 存档用的 reducer 状态:已收尾的轮里,每一张图都找得到原文位置的工具条目换成「只有 `imageRefs`」的形状,位置另记。
   * 活着的那一轮图照原样存(它的条目还会被更新,而更新是在原图上折的,`patchToolEntity` 拿旧图当底),位置也记下:
   * 装回来以后它收了尾,下一代存档才换得成位置。混有未定位小图时保留它的内联数据及大图的位置。
   * ❌ 不改 reducer 手里那一份:这里只拷要换的那几层。
   */
  private parserForArchive(): { parser: ParserState; images: Array<[string, (RecordImageRef | null)[]]> } {
    const state = this.parser.snapshotState();
    const images: Array<[string, (RecordImageRef | null)[]]> = [];
    const committed = state.transcript.committed.map((turn) => {
      const imaged = projectRecordImages(turn.items, true, this.imageOrigins, this.archivedImages, images);
      const items = imaged ? projectToolOutputs(imaged, this.outputOrigins) ?? imaged : this.projectOutputs(turn.items);
      return items !== turn.items ? { ...turn, items } : turn;
    });
    if (state.transcript.active) projectRecordImages(state.transcript.active.items, false, this.imageOrigins, this.archivedImages, images);
    return { parser: { ...state, transcript: { ...state.transcript, committed } }, images };
  }

  private projectOutputs(items: TranscriptItem[]): TranscriptItem[] {
    let projected = this.outputProjections.get(items);
    if (!projected) {
      projected = projectToolOutputs(items, this.outputOrigins) ?? items;
      this.outputProjections.set(items, projected);
    }
    return projected;
  }

  get epoch(): string {
    return this.epochValue;
  }

  async readToolImage(itemId: string, index: number): Promise<ToolImage | null> {
    if (typeof itemId !== 'string' || !Number.isSafeInteger(index) || index < 0) return null;
    const find = (items: readonly TranscriptItem[]): TranscriptItem | undefined => {
      for (const item of items) {
        if (item.id === itemId) return item;
        if (item.kind === 'tool-group') {
          const child = find(item.children);
          if (child) return child;
        }
      }
    };
    for (const turn of this.currentTurns()) {
      const item = find(turn.items);
      if (!item || !('toolCallId' in item)) continue;
      const inline = 'images' in item ? item.images?.[index] : undefined;
      if (inline && !readElidedPicture(inline.data)) return inline.data.length <= 8 * 1024 * 1024 ? inline : null;
      const image = 'imageRefs' in item ? item.imageRefs?.[index] : undefined;
      const mimeType = (inline ?? image)?.mimeType;
      if (mimeType === undefined) return null;
      const ref = await this.recordImageLocation(itemId, index, inline, image);
      if (!ref) return null;
      const data = await this.deps.readRecordImage?.(ref);
      return data == null ? null : { mimeType, data };
    }
    return null;
  }

  private async recordImageLocation(itemId: string, index: number, inline?: ToolImage, image?: ToolImageRef) {
    const ref = (inline && this.imageOrigins.get(inline.data)) ?? this.archivedImages.get(itemId)?.[index];
    if (ref || !image?.record) return ref;
    const path = await this.source.recordPath?.();
    return path ? { ...image.record, path, chars: image.chars } : null;
  }

  getCursor(): RecordCursor { return { epoch: this.epochValue, seq: this.seq }; }

  getRecordLineage() { return this.source.getLineage?.() ?? null; }

  getSnapshot(options?: { limit?: number; committedOnly?: boolean; recordOnly?: boolean }): TimelineSnapshot {
    const limit = options?.limit ?? this.defaultLimit;
    const all = options?.committedOnly ? this.recordTurns([...this.parser.history])
      : options?.recordOnly ? this.recordTurns([...this.parser.history, ...(this.parser.activeTurn ? [this.parser.activeTurn] : [])]) : this.currentTurns();
    const turns = limit >= all.length ? all : all.slice(all.length - limit);
    return {
      cursor: { epoch: this.epochValue, seq: this.seq },
      turns,
      settlements: [...this.settlements.values()],
      hasOlder: turns.length < all.length || (!options?.recordOnly && !options?.committedOnly && (all[0]?.seq ?? 0) > 0),
      ...this.recentActionsSnapshot(),
      queuedPrompts: [...this.queued],
      liveReply: this.liveReply,
      terminals: this.terminals,
      subagents: this.subagentSteps(null),
      ...this.runtimeSnapshot()
    };
  }

  /** Running subagents' calls: the newest ones for a snapshot (`after` null), the changed ones for a batch. */
  private subagentSteps(after: number | null): TimelineSubagent[] {
    return [...this.publishedSteps].map(([toolCallId, entry]) => {
      const all = [...entry.steps.values()];
      const steps = after === null ? all.slice(-TIMELINE_SUBAGENT_STEPS) : all.filter((step) => step.seq > after);
      const text = after === null || entry.textSeq > after;
      return {
        toolCallId,
        completedSteps: all.filter(({ step }) => step.status === 'done').length,
        steps: steps.map(({ step }) => step),
        ...(text && entry.output !== undefined ? { output: entry.output.slice(-TIMELINE_SUBAGENT_TEXT) } : {}),
        ...(text && entry.reasoning !== undefined ? { reasoning: entry.reasoning.slice(-TIMELINE_SUBAGENT_TEXT) } : {}),
      };
    });
  }

  /**
   * 往前翻。基准是**轮 id** 而不是下标：两次请求之间轮可能被分叉掉，下标会指到另一轮上去，
   * 那样翻出来的是错位的一段而不是更早的一段。
   */
  getOlder(input: { beforeTurnId: string; limit?: number }): TimelineOlderResult {
    const limit = input.limit ?? this.defaultLimit;
    const all = this.currentTurns();
    const index = all.findIndex((turn) => turn.id === input.beforeTurnId);
    // 基准轮已经不在这份时间线里（分叉/回滚掉了）：如实说「前面没有了」，
    // ❌ 不退回去从头给一段 —— 那一段接不到手里那份上。
    if (index <= 0) return { epoch: this.epochValue, turns: [], hasOlder: false };
    const start = Math.max(0, index - limit);
    return {
      epoch: this.epochValue,
      turns: all.slice(start, index),
      hasOlder: start > 0
    };
  }

  getAfter(cursor: RecordCursor, options: { terminalPatch?: boolean } = {}): TimelineAfterResult {
    if (cursor.epoch !== this.epochValue) {
      return {
        ok: false,
        reset: this.lastResetReason ?? 'epoch_changed',
        snapshot: this.getSnapshot()
      };
    }
    if (cursor.seq > this.seq) {
      // 游标比我还新 = 对面记着一段我没有的历史（宿主重开过、状态回退过）。
      return { ok: false, reset: 'cursor_ahead', snapshot: this.getSnapshot() };
    }
    const batch = this.batchAfter(cursor.seq, options.terminalPatch === true);
    // spec「补不上（…缺口太大）就整份重载」：缺口大过一份快照时，补缺口既不更省，
    // 拼接面还更大 —— 直接给整份，让对面换掉手里那份。
    if (batch.turns.length > this.defaultLimit) {
      return { ok: false, reset: 'gap_too_large', snapshot: this.getSnapshot() };
    }
    return { ok: true, batch };
  }

  subscribe(
    cursor: RecordCursor | null,
    listener: (result: TimelineAfterResult) => void,
    options: { terminalPatch?: boolean } = {}
  ): () => void {
    const start = cursor ?? { epoch: this.epochValue, seq: 0 };
    const subscriber: Subscriber = { cursor: start, listener, terminalPatch: options.terminalPatch === true };
    this.subscribers.add(subscriber);
    // 订阅那一刻先补缺口：不补的话订阅者要一直等到下一条记录才看得到任何东西。
    this.deliver(subscriber);
    return () => {
      this.subscribers.delete(subscriber);
    };
  }

  settle(input: { itemId: string; optionId: string | null; by: string }): SettleResult {
    const existing = this.settlements.get(input.itemId);
    if (existing && existing.state !== 'pending') {
      // compare-and-set：谁先答谁生效，第二个端拿到已有结算而不是覆盖它。
      return { ok: false, existing };
    }
    const settlement: Settlement = {
      // 保住 kind/title/detail/options：结算完手机还要显示"当时问的是什么、答的是哪一项"。
      ...(existing ?? { itemId: input.itemId }),
      itemId: input.itemId,
      state: 'resolved',
      optionId: input.optionId,
      resolvedBy: input.by,
      resolvedAt: this.now()
    };
    this.putSettlement(settlement);
    this.publish();
    return { ok: true, settlement };
  }

  syncPendingRequests(requests: readonly PendingRequest[]): void {
    const present = new Set<string>();
    for (const request of requests) {
      present.add(request.itemId);
      this.liveItemIds.add(request.itemId);
      const existing = this.settlements.get(request.itemId);
      // 已经有结局的不许被「它还在等」拉回去:CAS 抢完到 provider 那边真正消失之间有一小段窗口,
      // 那期间它照样出现在这一批里。倒回 pending = 同一条被答两次。
      if (existing && existing.state !== 'pending') continue;
      const next = pendingRequestSettlement(request);
      // 内容一字没变就别标脏:宿主是按活状态整份同步的,每次心跳都推一遍等于把同一张卡
      // 一秒广播一次到手机。
      if (existing && JSON.stringify(existing) === JSON.stringify(next)) continue;
      this.putSettlement(next);
    }

    for (const itemId of [...this.liveItemIds]) {
      if (present.has(itemId)) continue;
      this.liveItemIds.delete(itemId);
      const existing = this.settlements.get(itemId);
      if (!existing || existing.state !== 'pending') continue;
      this.putSettlement({
        ...existing,
        state: 'cancelled',
        optionId: null,
        resolvedBy: null,
        resolvedAt: this.now()
      });
    }
    this.publish();
  }

  syncQueuedPrompts(prompts: readonly QueuedPromptText[]): void {
    if (this.disposed) return;
    const next = prompts.map(({ id, text, queueEdit, clientMessageId }) => ({ id, text, ...(clientMessageId ? { clientMessageId } : {}), ...(queueEdit ? { queueEdit } : {}) }));
    // 宿主按活状态整份同步，没变就别推：每次心跳都广播一遍同一份队列是白占通道。
    if (JSON.stringify(next) === JSON.stringify(this.queued)) return;
    this.queued = next;
    this.queuedDirty = true;
    this.publish();
  }

  syncRuntime(told: RuntimeReading | null): void {
    const state = told && (({ failure, ...rest }) => ({ ...rest, ...(failure ? { failure: timelineFailure(failure) } : {}) }))(told);
    if (this.disposed || JSON.stringify(state) === JSON.stringify(this.runtimeState)) return;
    this.runtimeState = state;
    this.runtimeDirty = true;
    this.publish();
  }

  private runtimeSnapshot(): { runtime?: TimelineRuntime } {
    return this.runtimeState ? { runtime: { ...this.runtimeState, activeTurnId: this.runtimeTurn?.id ?? null } } : {};
  }

  syncTerminals(terminals: readonly TerminalState[]): void {
    if (this.disposed || JSON.stringify(this.terminals) === JSON.stringify(terminals)) return;
    this.terminals = terminals;
    this.terminalsDirty = true;
    this.publish();
  }

  syncActiveTurn(turn: TranscriptTurn | null): void {
    if (this.disposed) return;
    const prior = this.runtimeTurn;
    if (prior === turn) return;
    const moved = turn?.id !== prior?.id;
    if (moved && prior) this.heldTurns.push({ turn: prior, before: this.endedBeforeRuntime, existed: this.heldBeforeRuntime, readToNow: false });
    if (turn && moved) {
      const { turns } = this.recordedTurns();
      this.endedBeforeRuntime = endedTurnIds(turns);
      this.heldBeforeRuntime = turnIds(turns);
    }
    this.runtimeTurn = turn;
    if (moved && this.runtimeState) this.runtimeDirty = true;
    this.sent.learn(turn);
    // @@@runtime-wakes-record - a turn starting, ending or getting a new item is when its record changes: the first
    // file of a record not written yet (`awaiting`), another file it goes on in, a child's. The runtime says so itself,
    // so finding those never rests on a directory notification alone.
    if (moved || turn?.items.length !== prior?.items.length) this.readToNow(this.source.awaiting?.() === true);
    this.publish();
  }

  /** Reads the record as written by now; the turns held until then are then compared with all of it (`recordHolds`). */
  private readToNow(awaiting: boolean): void {
    const held = [...this.heldTurns];
    void this.catchUp().then(() => {
      for (const one of held) one.readToNow = true;
      if (held.length > 0) this.publish();
    }, (error: unknown) => {
      // A record found and not readable is a failure of this timeline; a tail read that failed is read again by its source.
      if (awaiting && !this.disposed) this.deps.onError?.(error);
    });
  }

  syncLiveReply(reply: SessionLiveReply | null): void {
    if (this.disposed) return;
    const change = compareLiveReply(this.liveReply, reply);
    if (change === 'same') return;
    this.liveReply = reply;
    this.liveReplyDirty = true;
    // First stage and phase boundaries are immediate. Coalesce only text in the same thought:
    // token-by-token full-text broadcasts would otherwise flood cross-device subscribers.
    if (change === 'continuing') {
      this.liveReplyTimer ??= setTimeout(() => { this.liveReplyTimer = null; this.publish(); }, 100);
    } else {
      if (this.liveReplyTimer) clearTimeout(this.liveReplyTimer);
      this.liveReplyTimer = null;
      this.publish();
    }
  }

  async catchUp(): Promise<void> {
    await this.source.catchUp?.();
    await this.deps.journal?.catchUp?.();
  }

  /**
   * 记录里这道提问还没有结果。只看记录:有 `questions` 的是记录认出来、宿主能代答的提问,
   * 结果一到就记 `resultRecorded` —— 认领(`settle`)不算结果,认领了选择器也还开着。
   */
  questionOpen(itemId: string): boolean {
    const settlement = this.settlements.get(itemId);
    return !!settlement?.questions && !settlement.resultRecorded && settlement.state !== 'cancelled';
  }

  cancelSettlement(itemId: string): void {
    const existing = this.settlements.get(itemId);
    // 已经有人答过的不许被"超时"抹掉：那会让界面把一个已生效的选择显示成作废。
    if (existing && existing.state !== 'pending') return;
    this.putSettlement({
      ...(existing ?? { itemId }),
      itemId,
      state: 'cancelled',
      optionId: null,
      resolvedBy: null,
      resolvedAt: this.now()
    });
    this.publish();
  }

  releaseSettlement(itemId: string): void {
    const existing = this.settlements.get(itemId);
    // 没答过的本来就还在等，回滚是空操作；已取消的是终态，❌ 不许被"回滚"复活成可答。
    if (!existing || existing.state !== 'resolved') return;
    // 提问的结果已经进了记录:选择器关了,放掉认领就是这条已经不需要回答了 —— 与没人认领时同一条规则。
    this.putSettlement({
      ...existing,
      state: existing.resultRecorded ? 'cancelled' : 'pending',
      optionId: null,
      resolvedBy: null,
      resolvedAt: existing.resultRecorded ? this.now() : null
    });
    this.publish();
  }

  dispose(): void {
    this.stopHostTurnEnds?.();
    this.stopHostTurnEnds = undefined;
    if (this.liveReplyTimer) clearTimeout(this.liveReplyTimer);
    this.liveReplyTimer = null;
    this.disposed = true;
    if (this.resetTimer) clearTimeout(this.resetTimer);
    this.resetTimer = null;
    this.subscribers.clear();
    this.source.stop();
    this.deps.journal?.stop();
  }

  // ─── 内部 ──────────────────────────────────────────────────────────────────

  private applyJournal(entries: readonly RecordEntry[]): void {
    if (this.disposed) return;
    const journal = this.deps.display?.journal;
    if (journal) { journal.entries(entries); return; }
    for (const entry of entries) {
      if (entry.committed) this.journalTurns.set(entry.key, { turn: entry.committed, recorded: entry.recorded === true });
    }
    this.needsPublish = true;
    this.publish();
  }

  private apply(entries: RecordEntry[]): void {
    if (this.disposed) return;
    if (this.applyEntries(entries)) this.publish();
    this.deps.onApplied?.(this);
    this.deps.display?.applied?.(this);
  }

  /** Fold entries into the parser; true when any changed it (a journal publishes its own turns). */
  private applyEntries(entries: RecordEntry[]): boolean {
    if (this.source.locator.harness === 'gugu') {
      this.applyJournal(entries);
      return false;
    }
    let changed = false;
    const index = this.deps.display?.index;
    for (const entry of index ? unseenDisplayEntries(entries, index) : entries) {
      // 去重按 key：同一件事从两个来源各报一次（分叉抄录、轮询重读）也只算一次。
      if (!index) {
        if (this.seenKeys.has(entry.key)) continue;
        this.seenKeys.add(entry.key);
      }
      const at = entry.at ?? this.lastAt ?? this.now();
      this.lastAt = at;
      if (entry.boundary) {
        this.lastBoundaryMessageId = entry.boundary.messageId ?? null;
        // 边界不是内容：它不进时间线，只把当前这一轮关掉并给它结局。
        // 没有活着的一轮时 reducer 自己 no-op，所以重复的边界是安全的。
        this.parser.settleTurn(outcomeOf(entry.boundary), at);
      } else if (entry.event) {
        // An event for a drained turn would otherwise land in the newest turn: drop it, as a settled stored row is never revised.
        if (this.prunedOwners.size && eventOwnerIds(entry.event).some((id) => this.prunedOwners.has(id))) {
          this.prunedDrops += 1;
          continue;
        }
        keepRecordImageOrigins(this.imageOrigins, entry.imageOrigins, entry.event);
        keepToolOutputOrigin(this.outputOrigins, entry.outputOrigin, entry.event);
        const before = this.parser.snapshotState();
        const boundaryBefore = this.lastBoundaryMessageId;
        // The turn an entry opens is named by the record (`RecordEntry.turn`, else its key), not by counting turns.
        this.parser.pushRecordEvent(entry.event, at, this.lastBoundaryMessageId, { key: entry.turn ?? entry.key, opens: entry.turn !== undefined });
        this.holdTurnStarts(entry, before, boundaryBefore, at);
        this.recordRecentActions(this.parser.activeTurn?.items ?? [], at);
        this.trackSettlement(entry.event, at);
      }
      changed = true;
    }
    return changed;
  }

  private async applyDisplay(entries: RecordEntry[]): Promise<void> {
    const planned = await this.deps.display!.beforeEntries?.(this, entries) ?? entries;
    if (this.disposed) return;
    let changed = false, run: RecordEntry[] = [];
    for (const one of planned) {
      if (!('revised' in one)) { run.push(one); continue; }
      changed = this.applyEntries(run) || changed;
      run = [];
      changed = this.applyStored(one) || changed;
    }
    changed = this.applyEntries(run) || changed;
    if (changed) this.publish();
    this.deps.onApplied?.(this);
    this.deps.display?.applied?.(this);
  }

  /**
   * An event for a stored turn folds as if that turn were still held: it joins the held turns for this one event, so
   * what the event adds after it (a background command's or subagent's finished row) lands in the timeline exactly where
   * it does when the turn is held. Whether a turn is still held depends on where a read cut its blocks; this does not.
   */
  private applyStored(stored: DisplayStoredEvent): boolean {
    const row = stored.row();
    const before = this.parser.snapshotState();
    const { committed, active } = before.transcript;
    // Never empty. A row leaves the window only through `displayCut`, which keeps the newest `defaultLimit` committed
    // turns. A resumed fold holds the last page of the whole lineage (every segment, not just the open one, which a
    // seal never leaves empty either), so a row older than that page has 19 or more committed turns after it.
    if (!committed.length) throw new Error('A stored turn was revised with no held turn after it');
    const control = row.control as DisplayTurnControl;
    const held = new Set(before.agents.map(agent => agent.agentId));
    const own = new Set(control.agents.map(agent => agent.agentId));
    this.parser.restoreState({ ...before, agents: [...control.agents.filter(agent => !held.has(agent.agentId)), ...before.agents],
      transcript: { committed: [row.turn, ...committed], active } });
    this.parser.setTurnIndexBase(this.retainedFrom - 1);
    this.turnStarts.unshift(row.start);
    const changed = this.applyEntries([stored.entry]);
    // The stored row places its own held outputs (`projectLateToolOutputs`); no held turn here uses this origin.
    if (stored.entry.event?.kind === 'tool_update') this.outputOrigins.delete(stored.entry.event.toolCallId);
    const after = this.parser.snapshotState();
    const revised = after.transcript.committed[0];
    if (revised?.id !== row.turn.id) throw new Error('A historical event changed its owning turn');
    this.parser.restoreState({ ...after, agents: after.agents.filter(agent => !own.has(agent.agentId) || held.has(agent.agentId)),
      transcript: { ...after.transcript, committed: after.transcript.committed.slice(1) } });
    this.parser.setTurnIndexBase(this.retainedFrom);
    this.turnStarts.shift();
    if (changed) stored.revised(revised, { agents: after.agents.filter(agent => own.has(agent.agentId)), plan: after.plan, active: false });
    return changed;
  }

  ownsDisplayEvent(event: NormalizedEvent): boolean { return this.parser.entityOwner(event) !== undefined; }

  holdsDisplayTurn(id: string): boolean { return this.heldRows.has(id); }

  publishDisplayRevision(row: DisplayTurn): void {
    // The mixed directory assigns this turn's public position and publishes its replacement after commit.
    if (this.displayJournalTurns) return;
    const seq = ++this.seq;
    this.displayRevisions.delete(row.turn.id);
    this.displayRevisions.set(row.turn.id, { turn: row.turn, metaSeq: seq, orderSeq: seq, touchedSeq: seq,
      items: new Map(row.turn.items.map(item => [item.id, { item, seq }])) });
    const oldest = this.displayRevisions.keys().next();
    if (this.displayRevisions.size > this.defaultLimit && !oldest.done) this.displayRevisions.delete(oldest.value);
    for (const subscriber of [...this.subscribers]) this.deliver(subscriber);
  }

  publishDisplayJournal(rows: readonly DisplayTurn[] | null, reset: boolean): void {
    if (rows === null && this.displayJournalTurns === null) return;
    this.displayJournalTurns = rows?.map(row => row.turn) ?? null;
    if (reset) {
      this.epochValue = this.newEpoch();
      this.lastResetReason = null;
      this.published.clear();
      this.removed.clear();
      this.displayRevisions.clear();
    }
    this.publish();
  }

  /** Bodies and per-turn control are written separately; the head never contains a historical collection. */
  displaySlice(): { turns: DisplayTurn[]; state: DisplayTailState } {
    const raw = this.parser.snapshotState();
    const { parser, images } = this.parserForArchive();
    const { active, committed } = parser.transcript;
    const original = active ? [...committed, active] : [...committed];
    const origins = this.displayOrigins(original, images);
    const native = this.recordTurns(original, origins.projected);
    this.joinedNativeTurns ||= original.length > native.length;
    const turns: DisplayTurn[] = native.map(shown => {
      // The reducer resumes at the last source position in a joined turn. The public directory
      // assigns dense positions after source turns and journal entries have been reconciled.
      const sourceSeq = origins.ends.get(shown.id)!;
      const turn = shown.seq === sourceSeq ? shown : { ...shown, seq: sourceSeq };
      const published = this.published.get(turn.id);
      const keys = new Set<string>();
      for (const item of turn.items) for (const key of this.ownerKeysOf(item)) keys.add(key);
      const agents = raw.agents.filter(agent => origins.turns.get(agent.launchTurnId ?? '') === turn.id);
      for (const agent of agents) {
        keys.add(`agent:${agent.agentId}`);
        if (agent.subagentSessionId) keys.add(`agent:${agent.subagentSessionId}`);
      }
      for (const key of keys) this.deps.display?.index.set('owners', key, turn.id);
      const itemIds = new Set<string>();
      const collect = (items: readonly TranscriptItem[]) => { for (const item of items) {
        itemIds.add(item.id);
        if (item.kind === 'tool-group') collect(item.children);
      } };
      collect(turn.items);
      let body = this.displayBodyItems.get(turn.items);
      if (!body) {
        const nativePromptItems: number[] = [];
        const items = turn.items.map((item, at) => {
          const raw = origins.nativePrompts.get(item.id);
          if (!raw) return item;
          nativePromptItems.push(at);
          return raw;
        });
        body = { items, nativePromptItems };
        this.displayBodyItems.set(turn.items, body);
      }
      const { items, nativePromptItems } = body;
      const nativeTurnIds = origins.nativeTurns.get(turn.id);
      return { turn: nativePromptItems.length ? { ...turn, items } : turn, start: origins.starts.get(turn.id) ?? null,
        ...(nativePromptItems.length ? { nativePromptItems } : {}),
        ...(nativeTurnIds?.some(id => id !== turn.id) ? { nativeTurnIds } : {}),
        published: { metaSeq: published?.metaSeq ?? this.seq + 1, orderSeq: published?.orderSeq ?? this.seq + 1,
          touchedSeq: published?.touchedSeq ?? this.seq + 1,
          items: [...itemIds].map(id => [id, published?.items.get(id)?.seq ?? this.seq + 1] as const) },
        control: { agents, plan: raw.plan, active: origins.turns.get(active?.id ?? '') === turn.id },
        settlements: [...origins.settlements].filter(([id]) => itemIds.has(id)).map(([, one]) => one),
        images: [...origins.images].filter(([id]) => itemIds.has(id)).map(([itemId, refs]) => ({ itemId, refs })) };
    });
    const cut = this.displayCut(raw.transcript.committed, raw.transcript.active, origins.turns);
    if (cut) {
      const dropped = raw.transcript.committed.slice(0, cut);
      const keep = raw.transcript.committed.slice(cut);
      const keepIds = new Set([...keep, ...(raw.transcript.active ? [raw.transcript.active] : [])].map(turn => turn.id));
      this.retainedFrom = keep[0]?.seq ?? this.retainedFrom + cut;
      this.parser.restoreState({ ...raw, agents: raw.agents.filter(agent => keepIds.has(agent.launchTurnId ?? '')),
        transcript: { ...raw.transcript, committed: keep } });
      this.parser.setTurnIndexBase(this.retainedFrom);
      this.turnStarts.splice(0, cut);
      for (const turn of dropped) {
        this.published.delete(turn.id);
        this.removed.delete(turn.id);
        const forget = (items: readonly TranscriptItem[]) => { for (const item of items) {
          const settlementId = settlementItemId(item);
          this.archivedImages.delete(item.id); this.settlements.delete(settlementId); this.settlementSeq.delete(settlementId);
          this.dirtySettlements.delete(settlementId);
          this.questionsAwaitingInput.delete(settlementId); this.recentActionSeen.delete(item.id);
          if ('toolCallId' in item) this.outputOrigins.delete(item.toolCallId);
          if (item.kind === 'tool-group') forget(item.children);
        } };
        forget(turn.items);
        collectOwnerIds(turn.items, new Set(), image => this.imageOrigins.delete(image));
      }
    }
    const held = [...this.parser.history, ...(this.parser.activeTurn ? [this.parser.activeTurn] : [])];
    this.heldRows = new Set(held.map(turn => origins.turns.get(turn.id) ?? turn.id));
    const kept = [...held, ...this.heldTurns.map(one => one.turn), ...(this.runtimeTurn ? [this.runtimeTurn] : [])];
    this.sent.retain(kept);
    const keptIds = new Set(kept.map(turn => turn.id));
    for (const id of this.adoptedIds.keys()) if (!keptIds.has(id)) this.adoptedIds.delete(id);
    const { transcript: _transcript, agents: _agents, plan: _plan, ...control } = this.parser.snapshotState();
    return { turns, state: { data: { parser: control }, turnIndexBase: this.retainedFrom, seq: this.seq,
      lastAt: this.lastAt, lastBoundaryMessageId: this.lastBoundaryMessageId,
      ...(this.joinedNativeTurns ? { joinedNativeTurns: true } : {}) } };
  }

  /** An item's owner keys, in `collectOwnerIds` order; a changed item is a new object. */
  private ownerKeysOf(item: TranscriptItem): readonly string[] {
    let keys = this.itemOwnerKeys.get(item);
    if (!keys) {
      const found = new Set<string>();
      collectOwnerIds([item], found, () => {});
      keys = [...found];
      this.itemOwnerKeys.set(item, keys);
    }
    return keys;
  }

  private displayCut(committed: readonly TranscriptTurn[], active: TranscriptTurn | null, publishedIds: ReadonlyMap<string, string>): number {
    let cut = Math.max(0, committed.length - this.defaultLimit);
    const first = committed[cut] ?? active;
    if (!first) return cut;
    const id = publishedIds.get(first.id);
    while (cut > 0 && publishedIds.get(committed[cut - 1]!.id) === id) cut--;
    return cut;
  }

  /** Preserve physical origins when a prompt receipt gives the turn (and its items) a published name. */
  private displayOrigins(original: readonly TranscriptTurn[], images: Array<[string, (RecordImageRef | null)[]]>) {
    const rawStarts = new Map(original.map((turn, index) => [turn.id, this.turnStarts[index] ?? null] as const));
    const rawImages = new Map(images);
    const result = {
      starts: new Map<string, TurnStart | null>(),
      turns: new Map<string, string>(),
      ends: new Map<string, number>(),
      images: new Map<string, (RecordImageRef | null)[]>(),
      settlements: new Map<string, Settlement>(),
      nativePrompts: new Map<string, TranscriptItem>(),
      nativeTurns: new Map<string, string[]>(),
      projected: (source: TranscriptTurn, shown: TranscriptTurn) => {
        result.turns.set(source.id, shown.id);
        const native = result.nativeTurns.get(shown.id) ?? [];
        native.push(...(this.storedNativeTurns.get(source.id) ?? [source.id]));
        result.nativeTurns.set(shown.id, native);
        result.ends.set(shown.id, source.seq);
        if (!result.starts.has(shown.id)) result.starts.set(shown.id, rawStarts.get(source.id) ?? null);
        carry(source.items, shown.items);
      },
    };
    const carry = (source: readonly TranscriptItem[], shown: readonly TranscriptItem[]) => {
      source.forEach((item, index) => {
        const display = shown[index]!;
        if (item.kind === 'message' && item.role === 'user' && display.kind === 'message'
          && (this.storedNativeItems.has(item.id) || typeof item._meta?.[HOST_PROMPT_HASH] !== 'string')
          && typeof display._meta?.[HOST_PROMPT_HASH] === 'string') {
          result.nativePrompts.set(display.id, { ...item, id: display.id, _meta: display._meta });
        }
        const refs = rawImages.get(item.id);
        if (refs) result.images.set(display.id, refs);
        const settlement = this.settlements.get(settlementItemId(item));
        const displayedId = settlementItemId(display);
        if (settlement) result.settlements.set(display.id,
          settlement.itemId === displayedId ? settlement : { ...settlement, itemId: displayedId });
        if (item.kind === 'tool-group' && display.kind === 'tool-group') carry(item.children, display.children);
      });
    };
    return result;
  }

  private holdTurnStarts(entry: RecordEntry, before: ParserState, boundaryBefore: string | null, at: number): void {
    const held = this.parser.history.length + (this.parser.activeTurn ? 1 : 0) - this.turnStarts.length;
    if (held <= 0) {
      this.turnStarts.length += held;
      return;
    }
    // A fill's turn start keeps what a read from there needs to go on as this one does (the parser state is immutable).
    const filePosition = this.deps.display && entry.filePosition;
    const position = entry.position ?? (filePosition ? filePosition.offset : undefined);
    const start: TurnStart | null = position === undefined ? null
      : { position, ...(filePosition ? { file: filePosition.file } : {}), ...(entry.state !== undefined ? { state: entry.state } : {}),
        timeline: { parser: { ...before, transcript: { committed: [], active: null } }, lastBoundaryMessageId: boundaryBefore, lastAt: at } satisfies CarriedState };
    for (let one = 0; one < held; one += 1) this.turnStarts.push(start);
  }

  heldStarts(): ReadonlyArray<TurnStart | null> {
    return this.turnStarts;
  }

  /**
   * Hand out committed turns and forget them (resume-mem). The last committed turn stays: it can still be reopened,
   * tailed or superseded. So does every turn from the first one with a running tool or subagent, whose card a later
   * line (a background subagent's own file) still completes, unless that holds back more than `DRAIN_HOLD_TURNS`.
   * Events that reach a turn already handed out are dropped by id (`prunedOwners`), as a settled stored row is never revised.
   */
  drainSettled(): { turns: TranscriptTurn[]; starts: Array<TurnStart | null>; prunedDrops: number; resets: number } {
    const state = this.parser.snapshotState();
    const { committed } = state.transcript;
    const last = committed.length - 1;
    const open = committed.findIndex((turn, index) => index < last && hasRunningItem(turn.items));
    const cut = open >= 0 && last - open <= DRAIN_HOLD_TURNS ? open : Math.max(0, last);
    const turns = committed.slice(0, cut);
    if (turns.length) {
      for (const turn of turns) {
        collectOwnerIds(turn.items, this.prunedOwners, (image) => this.imageOrigins.delete(image));
        forgetToolOutputs(turn.items, this.outputOrigins);
      }
      this.retainedFrom += turns.length;
      this.parser.restoreState({ ...state, transcript: { ...state.transcript, committed: committed.slice(cut) } });
      this.parser.setTurnIndexBase(this.retainedFrom);
      for (const turn of turns) this.published.delete(turn.id);
    }
    return { turns, starts: this.turnStarts.splice(0, turns.length), prunedDrops: this.prunedDrops, resets: this.resets };
  }

  /**
   * 提问型工具调用 → 一条待结算。
   *
   * ACP 里提问走的是请求应答，记录里只剩工具调用本身；不在这里认回来，手机就没有任何
   * 依据知道"这一步在等人回答"。provider 自己把这条工具调用做完了（有 tool_call_update）
   * ⇒ 有人答了 = 已经在别处答了（终端里直接答的);没答(拒答、超时、这一轮被停、codex 回「这一问用不了」)= 本地这条作废。
   * 答没答按工具判,判据只在 `questionAnswered`。
   */
  private trackSettlement(update: NormalizedEvent, at: number): void {
    if (update.kind === 'tool_call') return this.openQuestionSettlement(update, at);
    if (update.kind === 'tool_update') {
      this.fillLateQuestion(update, at);
      this.closeQuestionSettlement(update, at);
    }
  }

  private openQuestionSettlement(update: Extract<NormalizedEvent, { kind: 'tool_call' }>, at: number): void {
    const question = readQuestion(update);
    if (!question || this.settlements.has(question.itemId)) return;
    if (question.kind === 'question' && !question.questions) this.questionsAwaitingInput.set(question.itemId, question.toolName);
    // 连提问内容一起带上：只报一个 pending，手机知道"在等人答"却画不出卡片，
    // 那张卡就只能显示成一句干瞪眼的提示（契约 @@@settlement-prompt）。
    this.putSettlement({
      itemId: question.itemId,
      kind: question.kind,
      origin: { source: question.kind === 'question' ? 'harness-question' : 'harness-permission' },
      title: question.title,
      ...(question.detail !== undefined ? { detail: question.detail } : {}),
      ...(question.options.length > 0 ? { options: question.options } : {}),
      // 只有宿主能代答的提问才带整份题目(#6798);有它 ⇔ 手机能答。
      ...(question.questions && this.deps.answerableQuestions ? { questions: question.questions, askedAt: at } : {}),
      ...PENDING_RESOLUTION,
    });
  }

  private fillLateQuestion(update: Extract<NormalizedEvent, { kind: 'tool_update' }>, at: number): void {
    const awaiting = this.questionsAwaitingInput.get(update.toolCallId);
    if (awaiting === undefined || update.rawInput === undefined) return;
    const late = readQuestion({ toolCallId: update.toolCallId, title: awaiting, rawInput: update.rawInput ?? undefined });
    if (!late?.questions) return;
    this.questionsAwaitingInput.delete(update.toolCallId);
    const pending = this.settlements.get(update.toolCallId);
    if (pending?.state !== 'pending') return;
    this.putSettlement({
      ...pending,
      title: late.title,
      ...(late.detail !== undefined ? { detail: late.detail } : {}),
      ...(late.options.length > 0 ? { options: late.options } : {}),
      ...(this.deps.answerableQuestions ? { questions: late.questions, askedAt: at } : {}),
    });
  }

  private closeQuestionSettlement(update: Extract<NormalizedEvent, { kind: 'tool_update' }>, at: number): void {
    const existing = this.settlements.get(update.toolCallId);
    if (!existing || (update.status !== 'completed' && update.status !== 'failed')) return;
    // 能代答的提问记下「选择器关了」(questionOpen 靠它);结算照一条规则走,不分腿:
    // 认领过的是「已在某端回答」;没人认领、有人答了的是在别处答的(卡写「已在其他端回答」),
    // 没答的才是「这条已经不需要回答了」。❌ 都写成后者:终端里直接答过的每一问,回看时都成了「没答」;
    // ❌ 拿「正常结束」当「答了」:codex 没答的几种结局都是正常输出(见 questionAnswered)。
    const closed = existing.questions ? { resultRecorded: true } : {};
    if (existing.state !== 'pending') {
      if (existing.questions && !existing.resultRecorded) this.putSettlement({ ...existing, resultRecorded: true });
      return;
    }
    this.putSettlement({
      ...existing,
      ...closed,
      itemId: update.toolCallId,
      state: questionAnswered(this.questionToolName(update.toolCallId), update) ? 'resolved' : 'cancelled',
      optionId: null,
      resolvedBy: null,
      resolvedAt: at
    });
  }

  private putSettlement(settlement: Settlement): void {
    this.settlements.set(settlement.itemId, settlement);
    this.dirtySettlements.add(settlement.itemId);
  }

  private resetPrimaryJournal(): void {
    if (this.source.locator.harness !== 'gugu') return;
    this.deps.display?.journal?.reset();
    this.journalTurns.clear();
  }

  private reset(reason: Extract<RecordResetReason, 'source_replaced' | 'source_unreadable'>): void {
    if (this.disposed) return;
    this.epochValue = this.newEpoch();
    this.lastResetReason = reason;
    this.seq = 0;
    this.parser = new AcpTranscriptParser({ sessionId: this.deps.sessionId });
    this.storedNativeItems.clear();
    this.storedTurns.clear();
    this.storedNativeTurns.clear();
    this.seenKeys = new Set();
    this.published = new Map();
    this.publishedSteps = new Map();
    this.removed = new Map();
    this.settlements = new Map();
    this.questionsAwaitingInput = new Map();
    this.settlementSeq = new Map();
    this.dirtySettlements = new Set();
    // 换代后这张表也清空:宿主下一次同步会把当前全集重新报一遍。留着旧 id 只会让
    // 「这次没报 ⇒ 撤销」在一份还没被同步过的新代上误开火。
    this.liveItemIds = new Set();
    this.lastAt = null;
    this.lastBoundaryMessageId = null;
    this.recentActionEntries = new Map();
    this.recentActionSeen = new Set();
    this.imageOrigins = new Map();
    this.outputOrigins = new Map();
    this.archivedImages = new Map();
    this.retainedFrom = 0;
    this.turnStarts = [];
    this.heldRows = new Set();
    this.prunedOwners = new Set();
    this.displayRevisions.clear();
    this.displayJournalTurns = null;
    this.joinedNativeTurns = false;
    this.resetPrimaryJournal();
    this.resets += 1;
    this.needsPublish = true;
    // 不当场发：源紧接着就会把重读的内容送进来，那时快照才是完整的。
    // 但也不能只等它 —— 一份被删掉的记录不会再有任何 onEntries，所以补一个兜底节拍。
    if (!this.resetTimer) {
      this.resetTimer = setTimeout(() => {
        this.resetTimer = null;
        if (this.needsPublish) this.publish();
      }, 0) as ReturnType<typeof setTimeout> | number;
      // iOS WebKit returns a numeric handle while the desktop host returns a Node timer.
      if (typeof this.resetTimer === 'object') this.resetTimer.unref();
    }
  }

  /** 问这一问的工具:时间线里那条工具项的名字(存档装回来的待答也认得,parser 状态在存档里)。 */
  private questionToolName(toolCallId: string): string | null {
    const turns = this.currentTurns();
    for (let index = turns.length - 1; index >= 0; index -= 1) {
      const name = toolNameIn(turns[index].items, toolCallId);
      if (name !== null) return name;
    }
    return null;
  }

  private currentTurns(): TranscriptTurn[] {
    const { turns: recorded, base } = this.recordedTurns();
    const runtime = this.runtimeTurn;
    if (this.heldTurns.length > 0) this.heldTurns = this.heldTurns.filter((held) => {
      if (held.turn.id === runtime?.id || !recordHolds(recorded, held, held.readToNow)) return held.turn.id !== runtime?.id;
      this.handOver(held, recorded);
      return false;
    });
    const turns = this.adoptedIds.size === 0 ? recorded : recorded.map((turn) => this.withAdoptedIds(turn));
    return this.inPlace(withDrawnTurns(turns, [...this.heldTurns, ...(runtime ? [{ turn: runtime, before: this.endedBeforeRuntime }] : [])]), base);
  }

  /** A held runtime turn gives way to the record's copy of it (`recordHolds`): the copy keeps its rows' ids. */
  private handOver(held: DrawnTurn, recorded: readonly TranscriptTurn[]): void {
    const same = sameTurnAs(held.turn);
    const copy = recorded.find((turn) => !held.before.has(turn.id) && same(turn));
    if (!copy) return;
    if (copy.id !== held.turn.id) {
      this.deps.onTurnHandedOver?.(this.sent.missOf(copy.id) ?? 'no-receipt');
      return;
    }
    this.deps.onTurnHandedOver?.('kept');
    const ids = adoptedItemIds(held.turn, copy);
    if (ids.size > 0) this.adoptedIds.set(copy.id, ids);
  }

  private withAdoptedIds(turn: TranscriptTurn): TranscriptTurn {
    const ids = this.adoptedIds.get(turn.id);
    if (!ids) return turn;
    const cached = this.adoptedTurns.get(turn);
    if (cached) return cached;
    const items = turn.items.map((item) => {
      const id = ids.get(item.id);
      return id === undefined ? item : { ...item, id };
    });
    const next = items.every((item, index) => item === turn.items[index]) ? turn : { ...turn, items };
    this.adoptedTurns.set(turn, next);
    return next;
  }

  /** The record's turns with the journal's, before the runtime's turn in progress takes its place; `base`: the first record seq. */
  private recordedTurns(): { turns: TranscriptTurn[]; base: number } {
    if (this.displayJournalTurns) return { turns: [...this.displayJournalTurns], base: this.displayJournalTurns[0]?.seq ?? 0 };
    const active = this.parser.activeTurn;
    const folded = this.recordTurns(active ? [...this.parser.history, active] : [...this.parser.history]);
    const journal = [...this.journalTurns.values()];
    return { turns: withJournalTurns(folded,
      journal.filter((line) => !line.recorded).map((line) => line.turn),
      journal.filter((line) => line.recorded).map((line) => line.turn)), base: folded[0]?.seq ?? 0 };
  }

  /**
   * A turn's `seq` is its place in this timeline: readers order, page and find turns by it. Journal and runtime turns
   * come numbered by their own source (a notification is always 0), so each turn takes its position here; a turn that
   * kept its place keeps its object.
   */
  private inPlace(turns: TranscriptTurn[], base: number): TranscriptTurn[] {
    return turns.map((turn, index) => {
      const seq = base + index;
      if (turn.seq === seq) return turn;
      const cached = this.placed.get(turn);
      if (cached?.seq === seq) return cached;
      const placed = { ...turn, seq };
      this.placed.set(turn, placed);
      return placed;
    });
  }

  /** The record's turns with what only the host knows of them: how a turn ended, and what its person sent. */
  private recordTurns(turns: TranscriptTurn[], projected?: (source: TranscriptTurn, shown: TranscriptTurn) => void): TranscriptTurn[] {
    return this.sent.restore(this.withHostEnds(turns), projected);
  }

  private withHostEnds(turns: TranscriptTurn[]): TranscriptTurn[] {
    if (!this.hostEnds.length) return turns;
    return turns.map(turn => {
      const cached = this.hostEnded.get(turn);
      if (cached) return cached;
      const ended = applyHostTurnEnd(turn, this.hostEnds);
      this.hostEnded.set(turn, ended);
      return ended;
    });
  }

  /**
   * 把当前状态与上一次发布的比一遍，有差就 seq+1 并推给订阅者。
   *
   * 增量以**轮**为单位整轮替换：每一轮带着自己的完整当前状态，所以同一批应用两次结果一样 ——
   * 手机侧因此不需要任何"这条增量是不是重复了"的判断，重连时重放一段旧增量也无害。
   */
  private publish(): void {
    if (this.disposed || this.suspended) return;
    const turns = this.currentTurns();
    this.cancelRequestsFromEndedTurns(turns);
    const nextSeq = this.seq + 1;
    const dirty = this.needsPublish || this.dirtySettlements.size > 0 || this.liveDirty();

    // 先把要变的都算出来放一边，确认真有变化才提交 —— seq 只在有变化时前进。
    const { staged, alive } = this.stagePublishedTurns(turns, nextSeq);
    const { stagedSteps, running } = this.stagePublishedSubagents(nextSeq);
    const settledSubagents = [...this.publishedSteps.keys()].filter((id) => !running.has(id));
    const gone = [...this.published.keys()].filter((id) => !alive.has(id));
    if (!dirty && staged.size === 0 && stagedSteps.size === 0 && settledSubagents.length === 0 && gone.length === 0) return;

    this.seq = nextSeq;
    for (const [id, entry] of staged) {
      this.published.set(id, entry);
      this.removed.delete(id);
    }
    this.removePublishedTurns(gone, turns[0]?.seq ?? 0, nextSeq);
    for (const [id, entry] of stagedSteps) this.publishedSteps.set(id, entry);
    for (const id of settledSubagents) this.publishedSteps.delete(id);
    for (const id of this.dirtySettlements) this.settlementSeq.set(id, nextSeq);
    this.dirtySettlements.clear();
    if (this.terminalsDirty) this.stampTerminals(nextSeq);
    this.queuedDirty = false;
    this.liveReplyDirty = false;
    this.terminalsDirty = false;
    this.runtimeDirty = false;
    this.needsPublish = false;

    for (const subscriber of [...this.subscribers]) this.deliver(subscriber);
  }

  private removePublishedTurns(ids: readonly string[], first: number, nextSeq: number): void {
    for (const id of ids) {
      const evicted = this.deps.display && this.published.get(id)!.turn.seq < first;
      this.published.delete(id);
      // A turn aged out of this window still exists. Actual rollbacks must tell phone clients to remove it.
      if (!evicted) this.removed.set(id, nextSeq);
    }
  }

  /** A side channel (queue, live reply, terminals, the runtime's reading) changed since the last publish. */
  private liveDirty(): boolean {
    return this.queuedDirty || this.liveReplyDirty || this.terminalsDirty || this.runtimeDirty;
  }

  private cancelRequestsFromEndedTurns(turns: TranscriptTurn[]): void {
    // Questions held by this ended native turn have lost their answer channel too. Do not retain a false waiting state.
    for (const settlement of this.settlements.values()) {
      if (settlement.state !== 'pending') continue;
      const ended = turns.find(turn => turn.hostEnd && toolNameIn(turn.items, settlement.itemId) !== null);
      if (ended?.hostEnd) this.putSettlement({ ...settlement, state: 'cancelled', resolvedAt: ended.hostEnd.at });
    }
  }

  private stagePublishedTurns(turns: TranscriptTurn[], nextSeq: number) {
    const staged = new Map<string, PublishedTurn>();
    const alive = new Set<string>();
    for (const turn of turns) {
      alive.add(turn.id);
      const prior = this.published.get(turn.id);
      // 轮是不可变的：对象身份没换 = 这一轮一个字都没动，既不用重算 JSON 也不用逐条比对。
      // 不跳过的话，直播时每吐一段都要把**整条会话**重新序列化一遍，成本随会话长度线性涨
      // （实测 2000 轮的会话每推一次 28ms，而真正变了的只有最后那一轮）。
      if (prior && prior.turn === turn) continue;
      const { items, touched } = stagePublishedItems(turn.items, prior?.items, nextSeq);
      const metaSeq = prior && JSON.stringify(turnMeta(prior.turn)) === JSON.stringify(turnMeta(turn)) ? prior.metaSeq : nextSeq;
      const orderSeq = prior && sameOrder(prior.turn.items, turn.items) ? prior.orderSeq : nextSeq;
      if (!touched && metaSeq !== nextSeq && orderSeq !== nextSeq && prior) {
        // The same turn in a new object (restored again, placed again): keep this object, so the next publish skips it
        // by identity instead of comparing the whole turn as JSON again. Nothing changed, so no seq moves.
        this.published.set(turn.id, { ...prior, turn, items });
        continue;
      }
      staged.set(turn.id, { turn, metaSeq, orderSeq, items, touchedSeq: nextSeq });
    }
    return { staged, alive };
  }

  private stagePublishedSubagents(nextSeq: number) {
    const stagedSteps = new Map<string, PublishedSubagent>();
    const running = new Set<string>();
    for (const agent of this.parser.agents) {
      if (agent.status !== 'running' || !agent.subagentSessionId) continue;
      running.add(agent.toolCallId);
      const source = agent.steps ?? NO_STEPS;
      const prior = this.publishedSteps.get(agent.toolCallId);
      if (prior && prior.source === source && prior.output === agent.output && prior.reasoning === agent.reasoning) continue;
      const steps = prior && prior.source === source ? prior.steps : this.stageSubagentSteps(source, prior, nextSeq);
      const textSeq = prior && prior.output === agent.output && prior.reasoning === agent.reasoning ? prior.textSeq : nextSeq;
      stagedSteps.set(agent.toolCallId, { source, steps, output: agent.output, reasoning: agent.reasoning, textSeq });
    }
    return { stagedSteps, running };
  }

  private stageSubagentSteps(source: readonly ToolNode[], prior: PublishedSubagent | undefined, nextSeq: number) {
    const steps = new Map<string, { step: ToolNode; seq: number }>();
    for (const step of source) {
      if (step.kind === 'tool-group') continue;
      const was = prior?.steps.get(step.toolCallId);
      steps.set(step.toolCallId, was && was.step === step ? was : { step, seq: nextSeq });
      // A subagent's call is an action of this session, as it was when it sat inside the launching turn.
      const at = step.at ?? this.lastAt;
      if (!was && at !== null && at !== undefined) this.recordRecentActions([step], at);
    }
    return steps;
  }

  /** Which terminals changed in this publish (by content), and whether their order or membership did. */
  private stampTerminals(seq: number): void {
    const alive = new Set<string>();
    for (const terminal of this.terminals) {
      alive.add(terminal.terminalId);
      const json = JSON.stringify(terminal);
      if (this.publishedTerminals.get(terminal.terminalId)?.json !== json) this.publishedTerminals.set(terminal.terminalId, { json, seq });
    }
    for (const id of [...this.publishedTerminals.keys()]) if (!alive.has(id)) this.publishedTerminals.delete(id);
    const order = this.terminals.map((terminal) => terminal.terminalId).join('\u0000');
    if (order !== this.terminalOrder) {
      this.terminalOrder = order;
      this.terminalOrderSeq = seq;
    }
  }

  /** A batch's terminals for a reader that merges by id: the changed ones and the order, or nothing when none changed. */
  private terminalsAfter(seq: number): Pick<TimelineBatch, 'terminals' | 'terminalIds'> {
    const changed = this.terminals.filter((terminal) => (this.publishedTerminals.get(terminal.terminalId)?.seq ?? 0) > seq);
    if (changed.length === 0 && this.terminalOrderSeq <= seq) return {};
    return { terminalIds: this.terminals.map((terminal) => terminal.terminalId), terminals: changed };
  }

  private deliver(subscriber: Subscriber): void {
    const result = this.getAfter(subscriber.cursor, { terminalPatch: subscriber.terminalPatch });
    if (result.ok && result.batch.cursor.seq === subscriber.cursor.seq
      && !result.batch.turns.length && !result.batch.removedTurnIds.length && !result.batch.settlements.length) return;
    subscriber.cursor = result.ok ? result.batch.cursor : result.snapshot.cursor;
    subscriber.listener(result);
  }

  private batchAfter(seq: number, terminalPatch: boolean): TimelineBatch {
    const turns: TurnPatch[] = [];
    for (const entry of [...this.published.values(), ...this.displayRevisions.values()]) {
      if (entry.touchedSeq <= seq) continue;
      const { items: _items, ...meta } = entry.turn;
      const itemIds = entry.turn.items.map((item) => item.id);
      const changedItems: TranscriptItem[] = [];
      for (const id of itemIds) {
        const published = entry.items.get(id);
        if (published && published.seq > seq) changedItems.push(published.item);
      }
      turns.push({ ...meta, itemIds, items: changedItems });
    }
    turns.sort((a, b) => a.seq - b.seq);
    const removedTurnIds: string[] = [];
    for (const [id, at] of this.removed) if (at > seq) removedTurnIds.push(id);
    const settlements: Settlement[] = [];
    for (const [itemId, at] of this.settlementSeq) {
      if (at <= seq) continue;
      const settlement = this.settlements.get(itemId);
      if (settlement) settlements.push(settlement);
    }
    return {
      from: seq,
      cursor: { epoch: this.epochValue, seq: this.seq },
      turns,
      removedTurnIds,
      settlements,
      ...this.recentActionsSnapshot(),
      queuedPrompts: [...this.queued],
      liveReply: this.liveReply,
      ...(terminalPatch ? this.terminalsAfter(seq) : { terminals: this.terminals }),
      subagents: this.subagentSteps(seq),
      ...this.runtimeSnapshot()
    };
  }

  private recordRecentActions(items: readonly TranscriptItem[], at: number): void {
    forEachAction(items, (item, name) => {
      if (this.recentActionSeen.has(item.id)) return;
      this.recentActionSeen.add(item.id);
      this.recentActionEntries.set(item.id, { id: item.id, name, at });
    });
  }

  private recentActionsSnapshot(): { recentActions: string[]; lastActionAt: number | null } {
    const now = this.now();
    const entries = [...this.recentActionEntries.values()].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
    const latest = entries.at(-1);
    const recent = entries
      .filter((entry) => now - entry.at <= RECENT_ACTION_WINDOW_MS)
      .slice(-RECENT_ACTION_MAX_ENTRIES);
    const keepIds = new Set(recent.map((entry) => entry.id));
    // The last active time survives after its action leaves the visible window.
    if (latest) keepIds.add(latest.id);
    for (const { id } of entries) if (!keepIds.has(id)) this.recentActionEntries.delete(id);
    return { recentActions: recent.map((entry) => entry.name), lastActionAt: latest?.at ?? null };
  }
}

/** Native questions are registered by provider call ID; other settlements use the item ID. */
function settlementItemId(item: TranscriptItem): string {
  return 'toolCallId' in item ? item.toolCallId : item.id;
}

/** The tool calls a turn's items show as actions (`recentActionName`), nested ones included. */
function forEachAction(items: readonly TranscriptItem[], visit: (item: TranscriptItem, name: string) => void): void {
  for (const item of items) {
    if (item.kind === 'message' || item.kind === 'thinking' || item.kind === 'compaction' || item.kind === 'context-reset' || item.kind === 'session-notice') continue;
    if (item.kind === 'tool-group') {
      forEachAction(item.children, visit);
      continue;
    }
    const name = recentActionName(item);
    if (name) visit(item, name);
    if (item.children) forEachAction(item.children, visit);
  }
}

const PENDING_RESOLUTION = { state: 'pending', optionId: null, resolvedBy: null, resolvedAt: null } as const;

function pendingRequestSettlement(request: PendingRequest): Settlement {
  return {
    itemId: request.itemId,
    kind: request.kind,
    title: request.title,
    ...(request.subject !== undefined ? { subject: request.subject } : {}),
    ...(request.detail !== undefined ? { detail: request.detail } : {}),
    ...(request.options.length > 0 ? { options: request.options } : {}),
    ...(request.origin ? { origin: request.origin } : {}),
    ...(request.origin?.source === 'app-install' || request.origin?.source === 'agent-question'
      ? { host: { kind: request.origin.source, payload: request.origin.payload } }
      : {}),
    ...(request.origin?.source === 'agent-question' && request.questions ? { questions: request.questions, askedAt: request.askedAt } : {}),
    ...(request.origin?.source === 'agent-question' && request.skippable === true ? { skippable: true } : {}),
    ...(request.origin?.source === 'agent-question' && request.canDiscuss === true ? { canDiscuss: true } : {}),
    ...PENDING_RESOLUTION,
  };
}

function compareLiveReply(before: SessionLiveReply | null, after: SessionLiveReply | null): 'same' | 'continuing' | 'changed' {
  if (before === after) return 'same';
  if (!before || !after || before.sourceMessageId !== after.sourceMessageId) return 'changed';
  const a = before.activity;
  const b = after.activity;
  if (a.phase !== b.phase) return 'changed';
  if (a.phase === 'thinking' && b.phase === 'thinking') {
    if (a.id !== b.id || a.startedAt !== b.startedAt) return 'changed';
    return a.text === b.text ? 'same' : 'continuing';
  }
  if (a.phase === 'draft' && b.phase === 'draft') {
    if (a.id !== b.id) return 'changed';
    return a.text === b.text && a.replyToMessageId === b.replyToMessageId ? 'same' : 'continuing';
  }
  return a.phase === 'tools' && b.phase === 'tools' && a.count !== b.count ? 'changed' : 'same';
}

function stagePublishedItems(
  items: readonly TranscriptItem[],
  prior: ReadonlyMap<string, PublishedItem> | undefined,
  nextSeq: number,
) {
  // @@@publish-by-identity - 条目同样不可变:同一个对象 = 没变,只有换了对象的才按 JSON 比一次。从前每一轮、每一条都先
  // 序列化存下来备比:打开一条长会话的第一次发布要把整条会话(上百 MB)一口气序列化一遍,而那些串多数永远用不上。
  let touched = false;
  const nextItems = new Map<string, PublishedItem>();
  for (const item of items) {
    const existing = prior?.get(item.id);
    if (existing && (existing.item === item || JSON.stringify(existing.item) === JSON.stringify(item))) {
      nextItems.set(item.id, existing.item === item ? existing : { item, seq: existing.seq });
      continue;
    }
    nextItems.set(item.id, { item, seq: nextSeq });
    touched = true;
  }
  return { items: nextItems, touched };
}

function turnMeta(turn: TranscriptTurn): Omit<TranscriptTurn, 'items'> {
  const { items: _items, ...meta } = turn;
  return meta;
}

function sameOrder(a: readonly TranscriptItem[], b: readonly TranscriptItem[]): boolean {
  return a.length === b.length && a.every((item, index) => item.id === b[index].id);
}

function toolNameIn(items: readonly TranscriptItem[], toolCallId: string): string | null {
  for (const item of items) {
    if (item.kind !== 'tool-group' && !('toolCallId' in item)) continue;
    if ('toolCallId' in item && item.toolCallId === toolCallId) return toolCallName(item);
    const nested = item.children ? toolNameIn(item.children, toolCallId) : null;
    if (nested !== null) return nested;
  }
  return null;
}

// A historical update is folded outside the live timeline; save its source locations using the same projection as a normal turn.
export function projectLateToolImages(row: DisplayTurn, entry: RecordEntry): DisplayTurn {
  if (!entry.event || !entry.imageOrigins) return row;
  const origins = new Map<string, RecordImageRef>();
  keepRecordImageOrigins(origins, entry.imageOrigins, entry.event);
  if (!origins.size) return row;
  const stored = new Map(row.images.map(({ itemId, refs }) => [itemId, refs]));
  const images: Array<[string, (RecordImageRef | null)[]]> = [];
  const items = projectRecordImages(row.turn.items, true, origins, stored, images);
  return { ...row, turn: items ? { ...row.turn, items } : row.turn, images: images.map(([itemId, refs]) => ({ itemId, refs })) };
}

/** A historical update's large output stays in the record, as in a settled turn of the live timeline. */
export function projectLateToolOutputs(row: DisplayTurn, entry: RecordEntry): DisplayTurn {
  const origins = new Map<string, ToolOutputRecord>();
  if (entry.event) keepToolOutputOrigin(origins, entry.outputOrigin, entry.event);
  const items = projectToolOutputs(row.turn.items, origins);
  return items ? { ...row, turn: { ...row.turn, items } } : row;
}

function keepToolOutputOrigin(into: Map<string, ToolOutputRecord>, origin: ToolOutputRecord | undefined, event: NormalizedEvent): void {
  if (event.kind !== 'tool_update') return;
  if (origin) into.set(event.toolCallId, origin);
  else if (event.outputText !== undefined || event.rawOutput !== undefined) into.delete(event.toolCallId);
}

function forgetToolOutputs(items: readonly TranscriptItem[], origins: Map<string, ToolOutputRecord>): void {
  for (const item of items) {
    if ('toolCallId' in item) origins.delete(item.toolCallId);
    const children = (item as { children?: readonly TranscriptItem[] }).children;
    if (children) forgetToolOutputs(children, origins);
  }
}

type OutputFields = {
  kind: string; status?: string; tool?: string;
  toolCallId?: string; outputText?: string; rawOutput?: string; outputRecord?: ToolOutputRecord; children?: TranscriptItem[];
};

/** Tools whose output is drawn only in its own card, which reads it back when opened. */
const HOLDING_KINDS = new Set(['execute-tool-call', 'read-tool-call', 'search-tool-call', 'web-fetch-tool-call', 'mcp-tool-call', 'unknown-tool-call']);
/** MCP tools whose small receipt (a file, a video, an opened page) is read from the output without opening the card. */
const RECEIPT_TOOLS = new Set(['transcribe_audio', 'generate_video', 'open_in_tab']);

/** A failed call's output is its reason line; subagents, plans and patches read their output where they are drawn. */
function holdsOutputs(node: OutputFields): boolean {
  return node.status === 'done' && HOLDING_KINDS.has(node.kind) && !(node.tool !== undefined && RECEIPT_TOOLS.has(node.tool));
}

/**
 * Settled tools whose large output the record still has where `origins` says (checked by length, head and tail): the
 * output leaves the item and `outputRecord` says where it is. An output that came back inline (a later update) is
 * no longer held. Null when nothing changed.
 */
function projectToolOutputs(items: readonly TranscriptItem[], origins: ReadonlyMap<string, ToolOutputRecord>): TranscriptItem[] | null {
  let changed = false;
  const next = items.map((item) => {
    const node = item as unknown as OutputFields;
    const origin = node.toolCallId === undefined || !holdsOutputs(node) ? undefined : origins.get(node.toolCallId);
    let out = (heldItem(node, origin) ?? releasedItem(node) ?? item) as unknown as TranscriptItem;
    const children = node.children ? projectToolOutputs(node.children, origins) : null;
    if (children) out = { ...out, children } as TranscriptItem;
    if (out !== item) changed = true;
    return out;
  });
  return changed ? next : null;
}

/** The item without the outputs `origin` holds, `outputRecord` saying where they are; undefined when it holds none. */
function heldItem(node: OutputFields, origin: ToolOutputRecord | undefined): OutputFields | undefined {
  const text = origin?.outputText && matchesHeld(node.outputText, origin.outputText) ? origin.outputText : undefined;
  const raw = origin?.rawOutput && matchesHeld(node.rawOutput, origin.rawOutput) ? origin.rawOutput : undefined;
  if (!origin || (!text && !raw)) return undefined;
  const { outputText, rawOutput, outputRecord: _old, ...rest } = node;
  return {
    ...rest, ...(text || outputText === undefined ? {} : { outputText }), ...(raw || rawOutput === undefined ? {} : { rawOutput }),
    outputRecord: { start: origin.start, bytes: origin.bytes, ...(text ? { outputText: text } : {}), ...(raw ? { rawOutput: raw } : {}) },
  };
}

/** The item with a held output that came back inline no longer held; undefined when none did. */
function releasedItem(node: OutputFields): OutputFields | undefined {
  const held = node.outputRecord;
  const backText = Boolean(held?.outputText) && node.outputText !== undefined;
  const backRaw = Boolean(held?.rawOutput) && node.rawOutput !== undefined;
  if (!held || (!backText && !backRaw)) return undefined;
  const { outputRecord: _held, ...rest } = node;
  const { outputText, rawOutput, ...where } = held;
  const keepText = backText ? undefined : outputText, keepRaw = backRaw ? undefined : rawOutput;
  if (!keepText && !keepRaw) return rest;
  return { ...rest, outputRecord: { ...where, ...(keepText ? { outputText: keepText } : {}), ...(keepRaw ? { rawOutput: keepRaw } : {}) } };
}

function keepRecordImageOrigins(into: Map<string, RecordImageRef>, origins: RecordEntry['imageOrigins'], event: NormalizedEvent): void {
  if (!origins || event.kind !== 'tool_update') return;
  event.images?.forEach((image, index) => {
    const origin = origins.at(index);
    if (origin) into.set(image.data, origin);
  });
}

function projectRecordImages(items: readonly TranscriptItem[], strip: boolean, origins: ReadonlyMap<string, RecordImageRef>,
  stored: ReadonlyMap<string, readonly (RecordImageRef | null)[]>, images: Array<[string, (RecordImageRef | null)[]]>): TranscriptItem[] | null {
  let changed = false;
  const next: TranscriptItem[] = [];
  for (const item of items) {
    const node = item as unknown as { id: string; images?: ToolImage[]; imageRefs?: ToolImageRef[]; children?: TranscriptItem[] };
    let out = item;
    const shown = node.images;
    if (shown?.length) {
      // 装回来时还是活轮里的原图,位置随上一代存档带着(`archivedImages`),核对过正文才认。
      const refs = shown.map((image, index) => [origins.get(image.data), stored.get(node.id)?.[index]]
        .find((ref) => ref != null && sameImage(ref, image.data)) ?? null);
      if (refs.every((ref): ref is RecordImageRef => ref !== null)) {
        images.push([node.id, refs]);
        if (strip) {
          const { images: _images, ...rest } = node;
          out = { ...rest, imageRefs: shown.map(({ mimeType }, index) => ({ mimeType, chars: refs[index].chars })) } as unknown as TranscriptItem;
        }
      } else if (shown.some(image => readElidedPicture(image.data))) {
        images.push([node.id, refs]);
      }
    } else if (node.imageRefs?.length) {
      const refs = stored.get(node.id);
      if (refs) images.push([node.id, [...refs]]);
    }
    const children = node.children ? projectRecordImages(node.children, strip, origins, stored, images) : null;
    if (children) out = { ...out, children } as TranscriptItem;
    if (out !== item) changed = true;
    next.push(out);
  }
  return changed ? next : null;
}

/** 记下的位置说的就是这张图:字数、首尾都对得上。 */
function sameImage(ref: RecordImageRef, data: string): boolean {
  const elided = readElidedPicture(data);
  if (elided) return ref.start === elided.start && ref.chars === elided.chars && ref.bytes === elided.bytes
    && ref.head === elided.head && ref.tail === elided.tail;
  return ref.chars === data.length && data.startsWith(ref.head) && data.endsWith(ref.tail);
}

function outcomeOf(boundary: RecordBoundary): TranscriptTurnOutcome {
  if (boundary.kind === 'turn_aborted') return { kind: 'cancelled', reason: 'cancelled' };
  if (boundary.kind === 'turn_failed') {
    // A rebuilt transcript says the same as the live one: the recorded words, read by the one shared parser.
    const detail = boundary.teamCreditReason
      ? JSON.stringify({ error: { code: 'credits_exhausted', reason_code: boundary.teamCreditReason } })
      : boundary.creditExhausted
      ? '{"error":{"code":"credits_exhausted","message":"Gugu credits"}}'
      : boundary.detail && redactSecrets(boundary.detail);
    // A credit refusal is said by its typed card alone: the provider's raw words stay out of the row.
    const said = boundary.detail && !boundary.teamCreditReason && !boundary.creditExhausted
      ? upstreamSaid(boundary.detail, boundary.status ? { statusCode: boundary.status } : undefined) : undefined;
    return { kind: 'error', reason: 'prompt_failed', ...(detail ? { detail } : {}), ...(said ? { said } : {}) };
  }
  return { kind: 'done', reason: boundary.stopReason ?? 'end_turn' };
}

/** The ids an event folds into: the same fields `findEntityOwner` and the tool lookups read. */
export function eventOwnerIds(event: NormalizedEvent): string[] {
  const ids: string[] = [];
  const one = event as { kind: string; messageId?: string | null; toolCallId?: string; parentToolCallId?: string | null; planId?: string };
  if ((one.kind === 'message' || one.kind === 'thinking') && one.messageId) ids.push(`message:${one.messageId}`);
  if (one.toolCallId) ids.push(`tool:${one.toolCallId}`);
  if (one.parentToolCallId) ids.push(`tool:${one.parentToolCallId}`);
  const child = event as { subagentSessionId?: string; agentId?: string };
  if (child.subagentSessionId) ids.push(`agent:${child.subagentSessionId}`);
  if (child.agentId) ids.push(`agent:${child.agentId}`);
  if (one.kind === 'plan' || one.kind === 'plan_remove') ids.push(`plan:${one.planId ?? SESSION_PLAN_ID}`);
  return ids;
}

function collectOwnerIds(items: readonly TranscriptItem[], into: Set<string>, onImage: (data: string) => void): void {
  for (const item of items) {
    const node = item as unknown as { kind: string; id: string; toolCallId?: string; planId?: string; images?: ToolImage[]; children?: TranscriptItem[] };
    const own = /:(?:message|thinking):(.+)$/.exec(node.id)?.[1];
    if ((node.kind === 'message' || node.kind === 'thinking') && own) into.add(`message:${own}`);
    if (node.toolCallId) into.add(`tool:${node.toolCallId}`);
    if (node.kind === 'create-plan-tool-call' && node.planId) into.add(`plan:${node.planId}`);
    for (const image of node.images ?? []) onImage(image.data);
    if (node.children) collectOwnerIds(node.children, into, onImage);
  }
}

/** A running card can still be completed by a later line; how many turns it may hold back before ingestion drains anyway. */
const DRAIN_HOLD_TURNS = 64;

function hasRunningItem(items: readonly TranscriptItem[]): boolean {
  return items.some((item) => {
    const node = item as unknown as { status?: string; agentStatus?: string; children?: TranscriptItem[] };
    return node.status === 'running' || node.agentStatus === 'running' || (node.children ? hasRunningItem(node.children) : false);
  });
}

/**
 * The runtime's id for each item of the record's copy of a turn whose id differs, by the record's id: a tool call by
 * its call id, any other item by its place among the items of its kind and role (the n-th agent message is the n-th
 * agent message). Only the items both hold.
 */
function adoptedItemIds(runtime: TranscriptTurn, record: TranscriptTurn): Map<string, string> {
  const kindOf = (item: TranscriptItem) => ('toolCallId' in item && typeof item.toolCallId === 'string' ? `tool:${item.toolCallId}` : `${item.kind}:${'role' in item ? String(item.role) : ''}`);
  const byKind = (items: readonly TranscriptItem[]) => {
    const out = new Map<string, string[]>();
    for (const item of items) if (item.id !== undefined) out.set(kindOf(item), [...(out.get(kindOf(item)) ?? []), item.id]);
    return out;
  };
  const theirs = byKind(runtime.items);
  const ids = new Map<string, string>();
  for (const [kind, recordIds] of byKind(record.items)) {
    const runtimeIds = theirs.get(kind) ?? [];
    recordIds.forEach((id, index) => { const own = runtimeIds.at(index); if (own !== undefined && own !== id) ids.set(id, own); });
  }
  return ids;
}

/** A runtime failure as the timeline carries it (`TimelineFailure`): a start failure's cause without its stack or data. */
function timelineFailure(failure: SessionFailure): TimelineFailure {
  if (failure.kind !== 'start-failed') return failure;
  const { error } = failure;
  const cause = 'cause' in error ? error.cause : undefined;
  return { kind: failure.kind, message: failure.message, error: {
    type: error.type,
    ...(error.message !== undefined ? { message: error.message } : {}),
    ...(cause ? { cause: { name: cause.name, message: cause.message, ...(cause.code !== undefined ? { code: cause.code } : {}) } } : {}),
  } };
}
