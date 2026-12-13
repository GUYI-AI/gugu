import { endedTurnIds, ranFrom, tookOver, withDrawnTurns, type DrawnTurn } from './runtime-turn';
import { withJournalTurns } from './journal-turns';
import { journalSkeleton } from './journal-skeleton';
import { drawnWith, insertTurn, saidIn, withoutRanInserts, type HeldInsert } from './inserts';
import { InsertEchoes } from './insert-echoes';
import { guguToolEvent } from '../acp/transport/gugu-tool-identity';
import { HostPrompts, type HostPromptReceipts, type PromptTurnReceipts } from './host-prompts';
import type { TerminalState } from '../acp/models/terminals';
import type { SessionFailure } from '../acp/models/session';
import type { SessionLiveReply } from './live-reply';
import { applyHostTurnEnd, type HostTurnEnds, type HostTurnEnd } from './host-turn-end';
import type { NormalizedEvent } from '../acp/reducer/normalized-event';

import type { QueuedPrompt } from '../acp/models/prompt';
import { toolCallName, type ToolImage, type ToolImageRef } from '../acp/models/turns/tool-calls';
import type { TranscriptItem, TranscriptTurn, TranscriptTurnOutcome } from '../acp/models/turns/turn';
import { messageReferenceId } from '../acp/models/turns/message-reference';
import { RECENT_ACTION_MAX_ENTRIES, RECENT_ACTION_WINDOW_MS, recentActionName } from '../acp/recent-actions';
import { AcpTranscriptParser } from '../acp/reducer';
import { upstreamSaid } from '../acp/upstream-said';
import { redactSecrets } from '@gugu/session-shared/logger';
import type { ParserState } from '../acp/reducer/reducer';
import type {
  PendingRequest,
  RecordBoundary,
  RecordCursor,
  RecordEntry,
  RecordImageRef,
  RecordLine,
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
  TimelineSegment,
  TimelineTurnStore,
  TurnPatch
} from './contract';
import { TIMELINE_SEGMENT_TURNS, TIMELINE_SUBAGENT_STEPS, TIMELINE_SUBAGENT_TEXT } from './contract';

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
// 11: settled turns live in the turn store (`stored`); `parser` holds the resident ones only.
// 12: Gugu's tools are read under `mcp__gugu__<tool>` as they enter (`guguToolEvent`), whatever the harness spelled.
export const TIMELINE_ARCHIVE_VERSION = 12;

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
  /** reducer 的内部状态:已经进了转录存储的轮不在里面,只在 `stored`。 */
  readonly parser: ParserState;
  readonly stored: StoredTurns;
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
  readonly images: readonly (readonly [string, readonly RecordImageRef[]])[];
};

/** The record's turns that left memory for the turn store (`TimelineTurnStore`), a whole number of segments. */
type StoredTurns = {
  readonly generation: string;
  readonly count: number;
  /** Each one's start (null: none), in record order: where the journal's turns go among them (`withJournalTurns`). */
  readonly startedAt: readonly (number | null)[];
};

export type TurnPublishArchive = {
  readonly turnId: string;
  readonly metaSeq: number;
  readonly orderSeq: number;
  readonly touchedSeq: number;
  readonly items: readonly (readonly [string, number])[];
};

export type SessionTimelineDeps = {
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
   * Where settled turns go once more than `RESIDENT_TURNS` are held (@@@resident-turns); without one every turn stays
   * in memory. The fold thread and the session's timeline share it: one writes what the other reads.
   */
  turnStore?: TimelineTurnStore;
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
  /** The inserts the host knows of, each where the host placed it (`syncInserts`). */
  private inserts: readonly HeldInsert[] = [];
  private insertsRevision = 0;
  private insertedTurns = new WeakMap<TranscriptTurn, { revision: number; value: TranscriptTurn }>();
  private readonly echoes = new InsertEchoes();
  private readonly ownInsertTurns = new Map<string, { input: HeldInsert['insert']; turn: TranscriptTurn }>();
  private standalone: HeldInsert['insert'][] = [];
  /** The undelivered inserts on their own, by the id of the turn each is drawn as; placed by `journalPlaces`. */
  private undelivered: ReadonlyMap<string, HeldInsert['insert']> = new Map();
  private liveReply: SessionLiveReply | null = null;
  /** The runtime's turn in progress (`syncActiveTurn`): live like the rest of the side channels, never archived. */
  private runtimeTurn: TranscriptTurn | null = null;
  /** The turns that had ended when the runtime's turn started: none of them is a copy of it (`withoutCopiesOf`). */
  private endedBeforeRuntime: ReadonlySet<string> = new Set();
  /** The runtime's own state of the session (`syncRuntime`); null when no runtime reports on it. Never archived. */
  private runtimeState: Omit<TimelineRuntime, 'activeTurnId'> | null = null;
  private runtimeDirty = false;
  /**
   * The turns the runtime let go of that are not in the journal yet, oldest first: each is shown until the journal has
   * it as drawn (`journaled`), so a turn never leaves the timeline between its runtime letting go and its line being
   * read. One the runtime took back instead of ending (a prompt its agent refused) is never written: it goes when the
   * runtime's turn holds its message (`tookOver`).
   */
  private heldTurns: DrawnTurn[] = [];
  /** A drawn runtime turn as shown against one reading of the record (`withRecordedPictures`). */
  private picturedTurns = new WeakMap<TranscriptTurn, { recorded: readonly TranscriptTurn[]; value: TranscriptTurn }>();
  /** The journal's turns by key, in journal order; read again with the journal, never archived. */
  private journalTurns = new Map<string, TranscriptTurn>();
  /**
   * @@@journal-paged - a journal turn whose line can be read back (`RecordEntry.line`, `readCommitted`) is kept in
   * `journalTurns` as its skeleton (`journalSkeleton`), and whole only while it is resident: placed at or after the stored
   * record turns. A page that holds older ones reads them back from their lines for that read only, at most
   * `JOURNAL_WINDOW_BYTES` at a time. Resident journal turns count toward `drain`, so the record's segments leave for them
   * too; those placed in its last, partial segment or after it stay whole. Held whole, a 1.5 GB journal took 1.5 GB of heap
   * in the chat and again in the search index, and the app ran out of memory (Beta 12-12/13).
   */
  private journalWhole = new Map<string, TranscriptTurn>();
  private journalLines = new Map<string, RecordLine>();
  private journalKeys = new WeakMap<TranscriptTurn, string>();
  /** Resident journal turns drawn as their skeleton until read back (`loadJournal`); lines that could not be read back. */
  private journalWanted = new Set<string>();
  private journalUnreadable = new Set<string>();
  private journalLoading: Promise<void> | null = null;
  private latestStored: { stored: StoredTurns; start: number | null } | null = null;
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
  /** 存档装回来、图只剩位置的那些工具条目:条目 id → 每一张图的位置(与条目的 `imageRefs` 对齐)。 */
  private archivedImages = new Map<string, readonly RecordImageRef[]>();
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
  /**
   * `recordedTurns` as last read, with what it was read from. The live state (queue, live reply, terminals, the
   * runtime's turn) changes many times a turn and the record does not: each change used to fold every recorded turn.
   * The parser's history and turns are replaced, never changed in place; the journal and host ends are dropped here.
   */
  private recorded: { history: readonly TranscriptTurn[]; active: TranscriptTurn | null; sent: number; hostEnds: readonly HostTurnEnd[];
    edge: readonly TranscriptTurn[]; journal: unknown; live: string; value: TranscriptTurn[] } | null = null;
  private placed = new WeakMap<TranscriptTurn, TranscriptTurn>();
  /** The record's turns in the turn store (@@@resident-turns); the parser holds the ones after them. */
  private stored: StoredTurns = { generation: defaultNewEpoch(), count: 0, startedAt: [] };
  /** The last stored turns, read with the resident ones: a turn joined across the cut, a journal end beside it. */
  private edge: TranscriptTurn[] = [];
  /** Segments of this generation not written yet: read from here until they are. */
  private writing = new Map<number, TimelineSegment>();
  private writes: Promise<void> = Promise.resolve();
  /** The segments read last, for paging back one segment at a time. */
  private segmentCache = new Map<number, TimelineSegment>();
  /** Where turns no longer resident were seen (drained, paged): `getOlder` finds its turn by id without a scan. */
  private knownSeq = new Map<string, number>();
  private journalPlacing: { key: readonly unknown[]; lines: TranscriptTurn[]; places: number[] } | null = null;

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
    this.sent = new HostPrompts(deps.hostPrompts, deps.promptTurns);
  }

  async begin(): Promise<void> {
    // 整份读会分几十批进来。每批都发布一次只会把 seq 冲到几十，
    // 而那几十步没有任何订阅者看得到 —— 首轮统一算一次。
    this.suspended = true;
    const archive = this.deps.archive;
    const restored = archive != null && await this.restoreArchive(archive);
    try {
      await this.source.start(
        {
          onEntries: (entries) => this.apply(entries),
          onReset: (reason) => this.reset(reason),
          onError: (error) => this.deps.onError?.(error),
        },
        restored ? archive.resume : undefined
      );
      await this.deps.journal?.start({
        onEntries: (entries) => {
          // A new map for each change: what is placed by it (`journalPlaces`) is kept until it is replaced.
          this.journalTurns = new Map(this.journalTurns);
          for (const entry of entries) if (entry.committed) this.keepJournalTurn(entry.key, entry.committed, entry.line);
          // Resident journal turns are whole: past a store's worth, the record's oldest segments leave, and they with them.
          if (this.journalWhole.size >= RESIDENT_TURNS + TIMELINE_SEGMENT_TURNS) this.drain();
          this.recorded = null;
          this.needsPublish = true;
          this.publish();
        },
        onReset: () => {
          this.journalTurns = new Map();
          this.journalWhole.clear();
          this.journalLines.clear();
          this.journalWanted.clear();
          this.journalUnreadable.clear();
          this.echoes.reset('journal');
          this.recorded = null;
          this.needsPublish = true;
          this.publish();
        }
      });
    } finally {
      this.suspended = false;
    }
    this.trimJournal();
    // Register only after a successful read, and refresh any boundary recorded during that read.
    const hostEnds = this.deps.hostTurnEnds;
    this.hostEnds = hostEnds?.read() ?? [];
    this.hostEnded = new WeakMap();
    this.recorded = null;
    this.stopHostTurnEnds = hostEnds?.subscribe(() => {
      this.hostEnds = hostEnds.read();
      this.hostEnded = new WeakMap();
      this.recorded = null;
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
  private async restoreArchive(archive: TimelineArchive): Promise<boolean> {
    if (archive.version !== TIMELINE_ARCHIVE_VERSION) return false;
    const { stored } = archive;
    let edge: TranscriptTurn[] = [];
    if (stored.count > 0) {
      // Its turns are in a store this timeline cannot read, or are gone from it: read the record from the start.
      if (!this.deps.turnStore) return false;
      try {
        edge = (await this.deps.turnStore.read(stored.generation, stored.count / TIMELINE_SEGMENT_TURNS - 1)).turns.slice(-EDGE_TURNS);
      } catch (error) {
        this.deps.onError?.(error);
        return false;
      }
    }
    this.stored = stored;
    this.edge = edge;
    this.parser.restoreState(archive.parser);
    this.parser.setTurnIndexBase(stored.count);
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
    // Each source debits the record bytes it has read, so the archive says how much record it covers. Asked first:
    // the host may stop the sources right after this call.
    const budget = { remainingBytes: Number.MAX_SAFE_INTEGER };
    const reading = this.source.resumePoint?.(budget);
    // The head names the stored segments: each must be on disk first. One that failed was reported (`onError`).
    await this.writes;
    const resume = await reading;
    if (!resume || this.writing.size > 0) return null;
    const { parser, images } = this.parserForArchive();
    // Recent actions are pruned to what a snapshot shows when one is taken; a fold takes none, so they are pruned here,
    // or the archive carries every action ever timed.
    this.recentActionsSnapshot();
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
      stored: this.stored,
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
   * 装回来以后它收了尾,下一代存档才换得成位置。有一张找不到位置的条目整条照原样存 —— 只是省不下,不会错。
   * ❌ 不改 reducer 手里那一份:这里只拷要换的那几层。
   */
  private parserForArchive(): { parser: ParserState; images: Array<[string, RecordImageRef[]]> } {
    const state = this.parser.snapshotState();
    const { turns: committed, images } = this.leaveImages(state.transcript.committed);
    if (state.transcript.active) this.visitImages(state.transcript.active.items, false, images);
    return { parser: { ...state, transcript: { ...state.transcript, committed } }, images };
  }

  /** Settled turns with their pictures left in the record where each one's place is known, and those places. */
  private leaveImages(turns: readonly TranscriptTurn[]): { turns: TranscriptTurn[]; images: Array<[string, RecordImageRef[]]> } {
    const images: Array<[string, RecordImageRef[]]> = [];
    return { turns: turns.map((turn) => {
      const items = this.visitImages(turn.items, true, images);
      return items ? { ...turn, items } : turn;
    }), images };
  }

  private visitImages(items: readonly TranscriptItem[], strip: boolean, images: Array<[string, RecordImageRef[]]>): TranscriptItem[] | null {
    let changed = false;
    const next: TranscriptItem[] = [];
    for (const item of items) {
      const node = item as unknown as { id: string; images?: ToolImage[]; imageRefs?: ToolImageRef[]; children?: TranscriptItem[] };
      let out = item;
      const shown = node.images;
      if (shown?.length) {
        // 装回来时还是活轮里的原图,位置随上一代存档带着(`archivedImages`),核对过正文才认。
        const refs = shown.map((image, index) => [this.imageOrigins.get(image.data), this.archivedImages.get(node.id)?.[index]]
          .find((ref) => ref !== undefined && sameImage(ref, image.data)));
        if (refs.every((ref): ref is RecordImageRef => ref !== undefined)) {
          images.push([node.id, refs]);
          if (strip) {
            const { images: _images, ...rest } = node;
            out = { ...rest, imageRefs: shown.map(({ mimeType, data }) => ({ mimeType, chars: data.length })) } as unknown as TranscriptItem;
          }
        }
      } else if (node.imageRefs?.length) {
        const refs = this.archivedImages.get(node.id);
        if (refs) images.push([node.id, [...refs]]);
      }
      const children = node.children ? this.visitImages(node.children, strip, images) : null;
      if (children) out = { ...out, children } as TranscriptItem;
      if (out !== item) changed = true;
      next.push(out);
    }
    return changed ? next : null;
  }

  get epoch(): string {
    return this.epochValue;
  }

  async readToolImage(itemId: string, index: number): Promise<ToolImage | null> {
    if (typeof itemId !== 'string' || !Number.isSafeInteger(index) || index < 0) return null;
    for (const turn of this.currentTurns()) {
      const item = findItem(turn.items, itemId);
      if (item && 'toolCallId' in item) return await this.pictureOf(item, index, this.archivedImages.get(itemId)?.[index]) ?? this.recordedPicture(item, index);
    }
    // A turn no longer resident: its segment keeps where its pictures are.
    for (let segment = this.stored.count / TIMELINE_SEGMENT_TURNS - 1; segment >= 0; segment -= 1) {
      const { turns, images } = await this.segment(segment);
      const item = turns.map((turn) => findItem(turn.items, itemId)).find((one) => one !== undefined);
      if (item && 'toolCallId' in item) return this.pictureOf(item, index, images.find(([id]) => id === itemId)?.[1][index]);
    }
    return null;
  }

  /**
   * The runtime's turn in progress carries its pictures as refs only (`trimItemsForTransport`); the record's copy of the
   * same tool call has them once it is written. Its item ids are the record's own, so the tool call names it.
   */
  private recordedPicture(item: TranscriptItem, index: number): Promise<ToolImage | null> | null {
    const copy = recordedCopy(item, this.recordedTurns());
    return copy ? this.pictureOf(copy, index, this.archivedImages.get(copy.id)?.[index]) : null;
  }

  private async pictureOf(item: TranscriptItem, index: number, place: RecordImageRef | undefined): Promise<ToolImage | null> {
    const inline = 'images' in item ? item.images?.[index] : undefined;
    if (inline) return inline.data.length <= 8 * 1024 * 1024 ? inline : null;
    const image = 'imageRefs' in item ? item.imageRefs?.[index] : undefined;
    if (!image) return null;
    if (!place) return null;
    const data = await this.deps.readRecordImage?.(place);
    return data == null ? null : { mimeType: image.mimeType, data };
  }

  getCursor(): RecordCursor { return { epoch: this.epochValue, seq: this.seq }; }

  getRecordLineage() { return this.source.getLineage?.() ?? null; }

  getSnapshot(options?: { limit?: number }): TimelineSnapshot {
    const limit = options?.limit ?? this.defaultLimit;
    const all = this.currentTurns();
    const turns = limit >= all.length ? all : all.slice(all.length - limit);
    return {
      cursor: { epoch: this.epochValue, seq: this.seq },
      turns,
      settlements: [...this.settlements.values()],
      hasOlder: turns.length < all.length || this.stored.count > 0,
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
   * 那样翻出来的是错位的一段而不是更早的一段。Turns no longer resident are read back from the store, a segment at a time.
   */
  async getOlder(input: { beforeTurnId: string; limit?: number; until?: string }): Promise<TimelineOlderResult> {
    const { until } = input;
    // Back to a turn: as far as it lies, up to `READ_TO_TURNS`.
    const limit = until === undefined ? input.limit ?? this.defaultLimit : READ_TO_TURNS;
    const reached = (turn: TranscriptTurn) => turn.id === until || turn.items.some((item) => item.id === until || messageReferenceId(turn, item.id) === until);
    const epoch = this.epochValue;
    await this.journalDrawn();
    const resident = this.currentTurns();
    const revision = this.echoes.revision;
    const at = resident.findIndex((turn) => turn.id === input.beforeTurnId);
    const before = at >= 0 ? resident[at]!.seq : this.knownSeq.get(input.beforeTurnId) ?? await this.storedSeqOf(input.beforeTurnId);
    // 基准轮已经不在这份时间线里（分叉/回滚掉了）：如实说「前面没有了」，
    // ❌ 不退回去从头给一段 —— 那一段接不到手里那份上。
    if (before === undefined || (at === 0 && this.stored.count === 0)) return { epoch, turns: [], hasOlder: false };
    let turns = resident.filter((turn) => turn.seq < before);
    // Read back up to `before` itself, not to its record turn's segment: journal turns placed just before that turn come
    // between the two.
    let back = { rows: Math.min(this.stored.count, this.rowsBefore(before)), edge: Math.min(before, this.residentFrom()) };
    let found = until === undefined ? -1 : turns.findLastIndex(reached);
    while (found < 0 && turns.length < limit && back.edge > 0) {
      const read = await this.readBack(back);
      if (until !== undefined) found = read.turns.findLastIndex(reached);
      turns = [...read.turns, ...turns];
      back = read.next;
    }
    if (this.epochValue !== epoch) return { epoch: this.epochValue, turns: [], hasOlder: false };
    // An earlier segment can retire a placeholder already collected further down this very page.
    if (this.echoes.revision !== revision) {
      const hidden = new Set([...this.ownInsertTurns.values()].filter(row => this.echoes.has(row.input.id)).map(row => row.turn.id));
      turns = turns.filter(turn => !hidden.has(turn.id));
    }
    const page = turns.slice(found >= 0 ? found : Math.max(0, turns.length - limit));
    for (const turn of page) if (turn.seq < this.residentFrom()) this.knownSeq.set(turn.id, turn.seq);
    return { epoch, turns: page, hasOlder: turns.length > page.length || back.edge > 0 };
  }

  /**
   * The stored turns just before seq `edge` (record turns before row `rows`), one journal window of a segment (`journalWindows`),
   * and where the part not yet read then ends.
   */
  private async readBack({ rows, edge }: { rows: number; edge: number }): Promise<{ turns: TranscriptTurn[]; next: { rows: number; edge: number } }> {
    const from = Math.max(0, Math.floor((rows - 1) / TIMELINE_SEGMENT_TURNS) * TIMELINE_SEGMENT_TURNS);
    const windows = this.journalWindows(this.seqStart(from), edge);
    const [start] = windows.at(-1)!;
    const turns = await this.storedTurns(from, rows, [start, edge]);
    return { turns, next: windows.length > 1 ? { rows, edge: start } : { rows: from, edge: this.seqStart(from) } };
  }

  /** Every turn, oldest first: the stored ones a segment at a time, then the resident ones. */
  async *pages(): AsyncIterable<TranscriptTurn[]> {
    const epoch = this.epochValue;
    let rows = 0;
    while (rows < this.stored.count) {
      const to = rows + TIMELINE_SEGMENT_TURNS;
      for (const window of this.journalWindows(this.seqStart(rows), this.seqStart(to))) {
        const turns = await this.storedTurns(rows, to, window);
        if (this.epochValue !== epoch) throw new Error('The session record was replaced while its turns were read');
        yield turns;
      }
      rows = to;
    }
    const from = this.seqStart(rows);
    await this.journalDrawn();
    yield this.currentTurns().filter((turn) => turn.seq >= from);
  }

  /** The seq of a stored turn found by id, the newest segment first; undefined when no turn has that id. */
  private async storedSeqOf(turnId: string): Promise<number | undefined> {
    for (let rows = this.stored.count; rows > 0; rows -= TIMELINE_SEGMENT_TURNS) {
      // Ids only: the journal's turns as their skeletons, none read back.
      const turn = (await this.storedTurns(rows - TIMELINE_SEGMENT_TURNS, rows, undefined, false)).find((one) => one.id === turnId);
      if (turn) return turn.seq;
    }
    return undefined;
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

  settle(input: { itemId: string; optionId: string | null; by: string; note?: string }): SettleResult {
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
      resolvedAt: this.now(),
      ...(input.note ? { note: input.note } : {})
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

  syncInserts(inserts: readonly HeldInsert[]): void {
    // InsertPlaces.list() keeps its identity until a change, including while a reply streams.
    if (this.disposed || inserts === this.inserts) return;
    this.inserts = inserts;
    this.insertsRevision += 1;
    const own = inserts.flatMap(({ insert, place }) => place ? [] : [insert]);
    const ids = new Set(own.map(input => input.id));
    for (const id of this.ownInsertTurns.keys()) if (!ids.has(id)) this.ownInsertTurns.delete(id);
    this.standalone = own.filter(input => !input.undelivered);
    const failed = new Map(own.filter(input => input.undelivered).map(input => [this.ownInsertTurn(input).id, input]));
    if (this.echoes.sync(own, this.journalTurns) || failed.size !== this.undelivered.size ||
      [...failed].some(([id, input]) => this.undelivered.get(id) !== input)) {
      this.undelivered = failed;
      this.recorded = null;
      this.knownSeq.clear();
    }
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
    if (moved && prior) this.heldTurns.push({ turn: prior, before: this.endedBeforeRuntime, until: this.now() });
    if (turn && moved) {
      const before = endedTurnIds(this.recordedTurns());
      // When the host attaches after the record was read, the record may already have closed its
      // receipt-named copy of this still-running turn. That copy is not a turn before it.
      before.delete(turn.id);
      this.endedBeforeRuntime = before;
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

  /** Reads the record and the journal as written by now: a turn that ended is in the journal from here on. */
  private readToNow(awaiting: boolean): void {
    void this.catchUp().catch((error: unknown) => {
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
    this.journalWhole.clear();
  }

  // ─── 内部 ──────────────────────────────────────────────────────────────────

  private apply(entries: RecordEntry[]): void {
    if (this.disposed) return;
    let changed = false;
    for (const entry of entries) {
      // 去重按 key：同一件事从两个来源各报一次（分叉抄录、轮询重读）也只算一次。
      if (this.seenKeys.has(entry.key)) continue;
      this.seenKeys.add(entry.key);
      const at = entry.at ?? this.lastAt ?? this.now();
      this.lastAt = at;
      if (entry.boundary) {
        this.lastBoundaryMessageId = entry.boundary.messageId ?? null;
        // 边界不是内容：它不进时间线，只把当前这一轮关掉并给它结局。
        // 没有活着的一轮时 reducer 自己 no-op，所以重复的边界是安全的。
        this.parser.settleTurn(outcomeOf(entry.boundary), at);
      } else if (entry.event) {
        const event = guguToolEvent(entry.event, this.source.locator.toolNames);
        this.keepImageOrigins(entry.imageOrigins, event);
        // The turn an entry opens is named by the record (`RecordEntry.turn`, else its key), not by counting turns.
        this.parser.pushRecordEvent(event, at, this.lastBoundaryMessageId, { key: entry.turn ?? entry.key, opens: entry.turn !== undefined });
        this.recordRecentActions(this.parser.activeTurn?.items ?? [], at);
        this.trackSettlement(event, at);
      }
      changed = true;
    }
    if (!changed) return;
    this.drain();
    this.publish();
  }

  private keepImageOrigins(origins: RecordEntry['imageOrigins'], event: NormalizedEvent): void {
    if (!origins || event.kind !== 'tool_update') return;
    event.images?.forEach((image, index) => {
      const origin = origins.at(index);
      if (origin) this.imageOrigins.set(image.data, origin);
    });
  }

  /**
   * @@@resident-turns - a session's memory does not grow with its length: once more than `RESIDENT_TURNS` record
   * turns are held, the oldest whole segments go to the turn store and leave memory, the last few kept as the edge
   * (`edge`). A settled turn is not changed by a later line: a subagent's lines go to its registry entry
   * (`subagent_update`, `subagent_stream`), and a completion for a call no longer held is dropped by the reducer, not
   * put elsewhere. So a turn with a call still running stays, until `HOLD_TURNS` newer turns are held.
   * The journal's turns placed among them count too (@@@journal-paged): a journal turn is whole while it is resident, and a
   * journal can hold any number of turns beside a few of the record's.
   */
  private drain(): void {
    const store = this.deps.turnStore;
    const committed = this.parser.history;
    if (!store) return;
    const { places } = this.journalPlaces();
    const residents = (cut: number) => committed.length - cut + places.length - countBelow(places, this.stored.count + cut);
    let keep = 0;
    while (keep + TIMELINE_SEGMENT_TURNS <= committed.length && residents(keep) >= RESIDENT_TURNS + TIMELINE_SEGMENT_TURNS) keep += TIMELINE_SEGMENT_TURNS;
    const running = committed.findIndex((turn) => hasRunningItem(turn.items));
    if (running >= 0 && committed.length - running <= HOLD_TURNS) keep = Math.min(keep, running);
    const cut = keep - (keep % TIMELINE_SEGMENT_TURNS);
    if (cut === 0) return;
    const leaving = committed.slice(0, cut);
    const from = this.stored.count;
    const generation = this.stored.generation;
    for (let at = 0; at < cut; at += TIMELINE_SEGMENT_TURNS) {
      const segment = this.leaveImages(leaving.slice(at, at + TIMELINE_SEGMENT_TURNS));
      const index = (from + at) / TIMELINE_SEGMENT_TURNS;
      this.writing.set(index, segment);
      this.writes = this.writes.then(() => store.write(generation, index, segment)).then(
        () => { if (this.stored.generation === generation) this.writing.delete(index); },
        (error: unknown) => this.deps.onError?.(error));
      for (const [id] of segment.images) this.archivedImages.delete(id);
    }
    forEachImage(leaving, (data) => this.imageOrigins.delete(data));
    this.stored = { generation, count: from + cut, startedAt: [...this.stored.startedAt, ...leaving.map((turn) => turn.startedAt ?? null)] };
    this.edge = [...this.edge, ...leaving].slice(-EDGE_TURNS);
    const state = this.parser.snapshotState();
    this.parser.restoreState({ ...state, transcript: { ...state.transcript, committed: committed.slice(cut) } });
    this.parser.setTurnIndexBase(this.stored.count);
    // The turns that left were published as they were: a client holding them keeps them, and they are not removed.
    const resident = this.residentFrom();
    for (const [id, entry] of this.published) {
      if (entry.turn.seq >= resident) continue;
      this.published.delete(id);
      this.knownSeq.set(id, entry.turn.seq);
    }
    this.trimJournal();
  }

  /** A stored segment: still being written, read lately, or read from the store. */
  private async segment(index: number): Promise<TimelineSegment> {
    const held = this.writing.get(index) ?? this.segmentCache.get(index);
    if (held) return held;
    const generation = this.stored.generation;
    const read = await this.deps.turnStore!.read(generation, index);
    if (this.stored.generation === generation) {
      this.segmentCache.set(index, read);
      if (this.segmentCache.size > 3) this.segmentCache.delete(this.segmentCache.keys().next().value!);
    }
    return read;
  }

  /**
   * The turns of record turns `from`…`to` (stored ones) as the timeline shows them: with what the host knows of them,
   * the journal's turns among them. Read with a few turns either side, so a turn joined across the cut and a journal end
   * beside it come out the same as in any other read; a shown turn belongs to the read its `seq` falls in. `seqs`: only
   * the turns placed there (a journal window, `journalWindows`); `whole` false: the journal's turns as their skeletons.
   */
  private async storedTurns(from: number, to: number, seqs?: readonly [number, number], whole = true): Promise<TranscriptTurn[]> {
    const epoch = this.epochValue;
    const lo = Math.max(0, from - EDGE_TURNS);
    const resident = this.residentRows();
    const hi = Math.min(this.stored.count + resident.length, to + EDGE_TURNS);
    const rows: TranscriptTurn[] = [];
    for (let segment = Math.floor(lo / TIMELINE_SEGMENT_TURNS); segment * TIMELINE_SEGMENT_TURNS < Math.min(hi, this.stored.count); segment += 1) {
      const base = segment * TIMELINE_SEGMENT_TURNS;
      rows.push(...(await this.segment(segment)).turns.slice(Math.max(0, lo - base), hi - base));
    }
    rows.push(...resident.slice(0, Math.max(0, hi - this.stored.count)));
    const [seqFrom, seqTo] = seqs ?? [this.seqStart(from), this.seqStart(to)];
    const read = whole ? await this.readJournal(this.journalKeysIn(seqFrom, seqTo).map(({ key }) => key)) : null;
    // A reset while a segment was in flight must not teach the new branch an old echo.
    if (epoch !== this.epochValue) return [];
    const revision = this.echoes.revision;
    const turns = this.assemble(rows, lo, seqFrom, seqTo, read);
    if (revision !== this.echoes.revision) this.publish();
    return turns.filter(turn => !this.hiddenInsert(turn));
  }

  /** The record turns the parser holds, committed then active. */
  private residentRows(): TranscriptTurn[] {
    const active = this.parser.activeTurn;
    return active ? [...this.parser.history, active] : [...this.parser.history];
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

  private reset(reason: Extract<RecordResetReason, 'source_replaced' | 'source_unreadable'>): void {
    if (this.disposed) return;
    this.epochValue = this.newEpoch();
    this.lastResetReason = reason;
    this.seq = 0;
    this.parser = new AcpTranscriptParser({ sessionId: this.deps.sessionId });
    this.seenKeys = new Set();
    this.echoes.reset('record');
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
    this.archivedImages = new Map();
    this.stored = { generation: defaultNewEpoch(), count: 0, startedAt: [] };
    this.edge = [];
    this.writing = new Map();
    this.segmentCache = new Map();
    this.knownSeq = new Map();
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
    const inRecord = this.recordedTurns();
    const runtime = this.runtimeTurn;
    if (this.heldTurns.length > 0) this.heldTurns = this.heldTurns.filter((held) => !(runtime && tookOver(runtime, held.turn)) && !this.journaled(held.turn));
    const live = [...this.heldTurns, ...(runtime ? [{ turn: runtime, before: this.endedBeforeRuntime }] : [])];
    this.echoes.running(live.map(one => one.turn));
    const recorded = inRecord.filter(turn => !this.undelivered.has(turn.id));
    const undelivered = inRecord.filter(turn => this.undelivered.has(turn.id) && !this.hiddenInsert(turn));
    // An insert that came while nothing ran is a turn of its own until the agent's turn that took it has it. It stands
    // after the turns that had ended by then, before the turn that runs now. It is nobody's copy, and nothing is its.
    const own = this.standalone.filter(input => !this.echoes.has(input.id)).map(input => this.ownInsertTurn(input));
    const drawn = withDrawnTurns(recorded, live.map((one) => ({ ...one, turn: this.withInsertsOf(this.withRecordedPictures(one.turn, inRecord)) })));
    const running = drawn.splice(drawn.length - live.length);
    const placed = [...drawn, ...undelivered].sort((a, b) => a.seq - b.seq);
    const shown = [...placed, ...running.slice(0, this.heldTurns.length), ...own, ...running.slice(this.heldTurns.length)];
    // The runtime's turns come numbered by the runtime: each takes the place after the turn before it.
    for (let index = placed.length; index < shown.length; index += 1) {
      shown[index] = this.withSeq(shown[index]!, (shown[index - 1]?.seq ?? this.residentFrom() - 1) + 1);
    }
    return shown;
  }

  private hiddenInsert(turn: TranscriptTurn): boolean {
    const input = this.undelivered.get(turn.id);
    return !!input && this.echoes.has(input.id);
  }

  private ownInsertTurn(input: HeldInsert['insert']): TranscriptTurn {
    const known = this.ownInsertTurns.get(input.id);
    if (known?.input === input) return known.turn;
    const turn = insertTurn(input);
    this.ownInsertTurns.set(input.id, { input, turn });
    return turn;
  }

  /** A runtime turn as drawn among the inserts (`drawnWith`); the same object while neither changes. */
  private withInsertsOf(turn: TranscriptTurn): TranscriptTurn {
    if (this.inserts.length === 0) return turn;
    const kept = this.insertedTurns.get(turn);
    if (kept?.revision === this.insertsRevision) return kept.value;
    const value = drawnWith(turn, this.inserts,
      (insert) => this.deps.onError?.(new Error(`timeline: the item insert ${insert.id} stood after is gone from turn ${turn.id}`)));
    this.insertedTurns.set(turn, { revision: this.insertsRevision, value });
    return value;
  }

  /** The journal holds this turn of the runtime (the line id its host writes it under, `journalLineId`). */
  private journaled(turn: TranscriptTurn): boolean {
    return this.journalTurns.has(`gugu:${turn.id}@${turn.startedAt ?? 0}`);
  }

  /**
   * @@@runtime-pictures-follow-record - a runtime turn carries its tools' pictures as refs only, and only the record's
   * copy of the same tool call can be read (`recordedPicture`). A ref is shown once that copy holds its picture, so a
   * tile reads when its item gains the ref, and a picture the record has not written yet is still on its way.
   */
  private withRecordedPictures(turn: TranscriptTurn, recorded: readonly TranscriptTurn[]): TranscriptTurn {
    const kept = this.picturedTurns.get(turn);
    if (kept?.recorded === recorded) return kept.value;
    const items = this.withReadableRefs(turn.items, recorded);
    const value = items ? { ...turn, items } : turn;
    this.picturedTurns.set(turn, { recorded, value });
    return value;
  }

  private withReadableRefs(items: readonly TranscriptItem[], recorded: readonly TranscriptTurn[]): TranscriptItem[] | null {
    let changed = false;
    const next = items.map((item) => {
      let out = item;
      if (item.kind === 'tool-group') {
        const children = this.withReadableRefs(item.children, recorded);
        if (children) out = { ...item, children } as TranscriptItem;
      } else if ('imageRefs' in item && item.imageRefs?.length && !item.images?.length && !this.recordHoldsPictures(item, recorded)) {
        const { imageRefs: _refs, ...rest } = item;
        out = rest as TranscriptItem;
      }
      if (out !== item) changed = true;
      return out;
    });
    return changed ? next : null;
  }

  private recordHoldsPictures(item: TranscriptItem, recorded: readonly TranscriptTurn[]): boolean {
    const copy = recordedCopy(item, recorded);
    if (!copy) return false;
    if ('images' in copy && copy.images?.length) return true;
    return 'imageRefs' in copy && !!copy.imageRefs?.length && this.archivedImages.has(copy.id);
  }

  /** The person's messages in the runtime's turns: the one it runs, and those it let go of that the journal lacks yet. */
  private liveSaid(): string[] {
    return [...this.heldTurns.map((held) => held.turn), ...(this.runtimeTurn ? [this.runtimeTurn] : [])].flatMap(saidIn);
  }

  /** The resident record turns with the journal's, before the runtime's turn in progress takes its place. */
  private recordedTurns(): TranscriptTurn[] {
    const history = this.parser.history;
    const active = this.parser.activeTurn;
    const live = this.liveSaid().join('\n');
    const kept = this.recorded;
    if (kept && kept.history === history && kept.active === active && kept.sent === this.sent.revision && kept.hostEnds === this.hostEnds
      && kept.edge === this.edge && kept.journal === this.journalTurns && kept.live === live) return kept.value;
    const value = this.assemble([...this.edge, ...this.residentRows()], this.stored.count - this.edge.length, this.residentFrom(), Infinity);
    this.recorded = { history, active, sent: this.sent.revision, hostEnds: this.hostEnds, edge: this.edge, journal: this.journalTurns, live, value };
    return value;
  }

  /**
   * Record turns `lo`… as shown, those with a `seq` in `from`…`to`. A turn's `seq` is its place among the record's
   * turns, the journal's (`withJournalTurns`) and the undelivered messages': the same wherever it is read, whichever of
   * its turns are resident. A matched journal end and a turn joined into the one before (`HostPrompts.restore`) leave
   * their place unused.
   */
  private assemble(rows: readonly TranscriptTurn[], lo: number, from: number, to: number,
    read?: ReadonlyMap<string, TranscriptTurn> | null): TranscriptTurn[] {
    const { lines, places } = this.journalPlaces();
    const folded = this.recordTurns(rows.map((turn, index) => this.withSeq(turn, this.rowSeq(lo + index))));
    // Every journal turn, resident or not: a record turn one of them covers is not drawn here, wherever that one is.
    // Those drawn here are whole; the others place and cover as their skeletons (@@@journal-paged).
    const placed = lines.map((line, index) => {
      const seq = places[index]! + index;
      return this.withSeq(seq >= from && seq < to && read !== null ? this.wholeJournalTurn(line, read) : line, seq);
    });
    this.loadJournal();
    const turns = withJournalTurns(folded, placed.filter(turn => !this.undelivered.has(turn.id)), uncovered =>
      this.echoes.read(lo, to === Infinity ? Infinity : lo + rows.length, uncovered, seq => this.rowsBefore(seq)));
    // A running turn or a later page can supply an echo without changing this cached ordering.
    const undelivered = placed.filter(turn => this.undelivered.has(turn.id));
    return [...turns, ...undelivered].filter((turn) => turn.seq >= from && turn.seq < to).sort((a, b) => a.seq - b.seq);
  }

  /** A journal line read: kept as its skeleton when it can be read back, and whole while it is resident (@@@journal-paged). */
  private keepJournalTurn(key: string, turn: TranscriptTurn, line: RecordLine | undefined): void {
    const paged = line !== undefined && this.deps.journal?.readCommitted !== undefined;
    const kept = paged ? journalSkeleton(turn) : turn;
    this.journalTurns.set(key, kept);
    this.journalKeys.set(kept, key);
    this.echoes.wrote(key, kept);
    this.journalUnreadable.delete(key);
    if (!paged) {
      this.journalLines.delete(key);
      this.journalWhole.delete(key);
      return;
    }
    this.journalLines.set(key, line);
    // Resident: it goes after every stored record turn, so after the latest of their starts (`journalPlaces`).
    const latest = this.latestStoredStart();
    if (latest === null || (ranFrom(turn) ?? -Infinity) >= latest) this.journalWhole.set(key, turn);
    else this.journalWhole.delete(key);
  }

  private latestStoredStart(): number | null {
    if (this.latestStored?.stored !== this.stored) {
      let start: number | null = null;
      for (const one of this.stored.startedAt) if (one !== null && (start === null || one > start)) start = one;
      this.latestStored = { stored: this.stored, start };
    }
    return this.latestStored.start;
  }

  /** A journal turn whole: as read for this page, as kept while resident, or (still being read back) its skeleton. */
  private wholeJournalTurn(line: TranscriptTurn, read?: ReadonlyMap<string, TranscriptTurn>): TranscriptTurn {
    const key = this.journalKeys.get(line);
    if (key === undefined || !this.journalLines.has(key)) return line;
    const whole = read?.get(key) ?? this.journalWhole.get(key);
    if (whole) return whole;
    if (!this.journalUnreadable.has(key)) this.journalWanted.add(key);
    return line;
  }

  /** Reads back the resident journal turns drawn as skeletons, then draws them again. */
  private loadJournal(): void {
    if (this.journalLoading || this.journalWanted.size === 0 || this.disposed) return;
    const keys = [...this.journalWanted];
    this.journalWanted.clear();
    this.journalLoading = this.readJournal(keys).then((read) => {
      for (const [key, turn] of read) this.journalWhole.set(key, turn);
      this.journalLoading = null;
      if (read.size > 0 && !this.disposed) {
        this.recorded = null;
        this.needsPublish = true;
        this.publish();
      }
      this.loadJournal();
    });
  }

  /** The resident journal turns all whole (`loadJournal` done), for a reader that takes them as they are drawn. */
  private async journalDrawn(): Promise<void> {
    for (;;) {
      this.currentTurns();
      if (!this.journalLoading && this.journalWanted.size === 0) return;
      this.loadJournal();
      await this.journalLoading;
    }
  }

  /** The journal turns placed at seqs `from`…`to` that are not kept whole, in seq order: their keys, seqs and line sizes. */
  private journalKeysIn(from: number, to: number): { key: string; seq: number; bytes: number }[] {
    const { lines, places } = this.journalPlaces();
    const keys: { key: string; seq: number; bytes: number }[] = [];
    lines.forEach((line, index) => {
      const seq = places[index]! + index;
      const key = this.journalKeys.get(line);
      const read = key === undefined || this.journalWhole.has(key) ? undefined : this.journalLines.get(key);
      if (seq >= from && seq < to && read) keys.push({ key: key!, seq, bytes: read.bytes });
    });
    return keys;
  }

  /**
   * Seqs `from`…`to` cut into windows that each read back at most `JOURNAL_WINDOW_BYTES` of journal lines (or one line,
   * when a line alone is more): a segment of the record can hold any number of journal turns (@@@journal-paged).
   */
  private journalWindows(from: number, to: number): [number, number][] {
    const cuts = [from];
    let bytes = 0;
    for (const one of this.journalKeysIn(from, to)) {
      if (bytes > 0 && bytes + one.bytes > JOURNAL_WINDOW_BYTES) {
        cuts.push(one.seq);
        bytes = 0;
      }
      bytes += one.bytes;
    }
    cuts.push(to);
    return cuts.slice(1).map((end, index) => [cuts[index]!, end]);
  }

  /**
   * Journal turns read back from their lines. One whose line now holds another (a revert rewrote the journal, and the new
   * file is being read) is skipped: its new line replaces its skeleton. One that cannot be read is drawn as its skeleton.
   */
  private async readJournal(keys: readonly string[]): Promise<Map<string, TranscriptTurn>> {
    const read = new Map<string, TranscriptTurn>();
    const readCommitted = this.deps.journal?.readCommitted;
    if (!readCommitted) return read;
    for (const key of keys) {
      const line = this.journalLines.get(key);
      const kept = this.journalTurns.get(key);
      if (!line || !kept) continue;
      const found = await readCommitted(line).catch((error: unknown) => { this.deps.onError?.(error); return null; });
      if (this.journalTurns.get(key) !== kept) continue;
      if (found?.key === key) read.set(key, found.committed);
      else {
        this.journalUnreadable.add(key);
        this.deps.onError?.(new Error(`timeline: journal line of ${key} could not be read back`));
      }
    }
    return read;
  }

  /** Journal turns no longer resident leave memory whole; their skeletons stay (@@@journal-paged). */
  private trimJournal(): void {
    if (this.journalWhole.size === 0) return;
    const { lines, places } = this.journalPlaces();
    const from = this.residentFrom();
    lines.forEach((line, index) => {
      if (places[index]! + index >= from) return;
      const key = this.journalKeys.get(line);
      if (key !== undefined && this.journalLines.has(key)) this.journalWhole.delete(key);
    });
  }

  /**
   * Where each journal turn and each undelivered message goes among the record's turns, by when it ran here (`ranFrom`;
   * a message not yet taken, by when it was sent, by the same device's clock): before the turn at its place.
   */
  private journalPlaces(): { lines: TranscriptTurn[]; places: number[] } {
    const history = this.parser.history;
    const active = this.parser.activeTurn;
    const live = this.liveSaid();
    const key = [this.journalTurns, this.undelivered, this.stored, history, active, live.join('\n')];
    const kept = this.journalPlacing;
    if (kept && kept.key.every((part, index) => part === key[index])) return kept;
    // By when each ran on this device (`ranFrom`), not when its prompt was sent: a prompt held while the engine had lost
    // the session was sent before "continue in a new engine session" was clicked, and runs after the line that click wrote
    // (`restart@…`, dated at the click). Earlier builds sorted by send time, and a second restart on one copied that order
    // into the journal; read by run time, every restart line goes back above the first turn its session ran.
    // A held message's own turn, copied there by a restart while it was held, steps aside once the turn it went into is
    // drawn (`withoutRanInserts`): from the journal, or from the runtime while it runs and until the journal has it.
    const lines = [...withoutRanInserts([...this.journalTurns.values()], live), ...[...this.undelivered.values()].map((insert) => this.ownInsertTurn(insert))]
      .sort((a, b) => (ranFrom(a) ?? -Infinity) - (ranFrom(b) ?? -Infinity));
    const places: number[] = [];
    const starts = [...this.stored.startedAt, ...this.residentRows().map((turn) => turn.startedAt ?? null)];
    for (let row = 0; row < starts.length && places.length < lines.length; row += 1) {
      const start = starts[row];
      if (start === null || start === undefined) continue;
      while (places.length < lines.length && (ranFrom(lines[places.length]!) ?? -Infinity) < start) places.push(row);
    }
    while (places.length < lines.length) places.push(starts.length);
    this.journalPlacing = { key, lines, places };
    return this.journalPlacing;
  }

  /** The seq of record turn `row`: its place, after the journal's turns that go before it. */
  private rowSeq(row: number): number {
    return row + countBelow(this.journalPlaces().places, row + 1);
  }

  /** The first seq record turn `row` and the journal's turns before it can have. */
  private seqStart(row: number): number {
    return row + countBelow(this.journalPlaces().places, row);
  }

  /** The seq the resident turns start at. */
  private residentFrom(): number {
    return this.seqStart(this.stored.count);
  }

  /** How many record turns have a seq below `seq`. */
  private rowsBefore(seq: number): number {
    const { places } = this.journalPlaces();
    let low = 0;
    let high = this.stored.count + this.residentRows().length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (middle + countBelow(places, middle + 1) < seq) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  private withSeq(turn: TranscriptTurn, seq: number): TranscriptTurn {
    if (turn.seq === seq) return turn;
    const cached = this.placed.get(turn);
    if (cached?.seq === seq) return cached;
    const placed = { ...turn, seq };
    this.placed.set(turn, placed);
    return placed;
  }

  /** The record's turns with what only the host knows of them: how a turn ended, and what its person sent. */
  private recordTurns(turns: TranscriptTurn[]): TranscriptTurn[] {
    return this.sent.restore(this.withHostEnds(turns));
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
    for (const id of gone) {
      // 轮消失只可能来自分叉/回滚：得显式告诉手机把它抹掉，否则它会永远挂在那儿。
      this.published.delete(id);
      this.removed.set(id, nextSeq);
    }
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
    for (const entry of this.published.values()) {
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
    ...(request.tool !== undefined ? { tool: request.tool } : {}),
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

/** 记下的位置说的就是这张图:字数、首尾都对得上。 */
function sameImage(ref: RecordImageRef, data: string): boolean {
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

/** Record turns held in memory before the oldest segments go to the turn store (@@@resident-turns). */
const RESIDENT_TURNS = 64;
/** How many newer turns a turn with a running call holds in memory before it goes to the store anyway. */
const HOLD_TURNS = 256;
/** Stored turns read beside the ones asked for (`storedTurns`): a joined turn or a journal end across the cut. */
const EDGE_TURNS = 8;
/** At most this much of the journal is read back whole for one read of older turns (`journalWindows`). */
const JOURNAL_WINDOW_BYTES = 16 * 1024 * 1024;
/** How many turns one read back to a turn gathers before it answers with what it has (`getOlder`'s `until`). */
const READ_TO_TURNS = 1024;

/** How many of `sorted` (ascending) are below `value`. */
function countBelow(sorted: readonly number[], value: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (sorted[middle]! < value) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The record's item for `item`'s tool call, newest turn first: a runtime turn's item ids are not the record's. */
function recordedCopy(item: TranscriptItem, recorded: readonly TranscriptTurn[]): TranscriptItem | undefined {
  const callId = 'toolCallId' in item ? item.toolCallId : undefined;
  if (typeof callId !== 'string') return undefined;
  for (let index = recorded.length - 1; index >= 0; index -= 1) {
    const copy = findItem(recorded[index]!.items, (one) => one !== item && 'toolCallId' in one && one.toolCallId === callId);
    if (copy) return copy;
  }
  return undefined;
}

function findItem(items: readonly TranscriptItem[], match: string | ((item: TranscriptItem) => boolean)): TranscriptItem | undefined {
  for (const item of items) {
    if (typeof match === 'string' ? item.id === match : match(item)) return item;
    if (item.kind === 'tool-group') {
      const child = findItem(item.children, match);
      if (child) return child;
    }
  }
}

function forEachImage(turns: readonly TranscriptTurn[], visit: (data: string) => void): void {
  const walk = (items: readonly TranscriptItem[]): void => {
    for (const item of items) {
      const node = item as unknown as { images?: ToolImage[]; children?: TranscriptItem[] };
      for (const image of node.images ?? []) visit(image.data);
      if (node.children) walk(node.children);
    }
  };
  for (const turn of turns) walk(turn.items);
}

function hasRunningItem(items: readonly TranscriptItem[]): boolean {
  return items.some((item) => {
    const node = item as unknown as { status?: string; agentStatus?: string; children?: TranscriptItem[] };
    return node.status === 'running' || node.agentStatus === 'running' || (node.children ? hasRunningItem(node.children) : false);
  });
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
