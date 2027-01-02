import { isDeepEqual } from '@gugu/session-shared';
import { endedTurnIds, ranFrom, tookOver, withDrawnTurns, type DrawnTurn } from './runtime-turn';
import { drawnWith, insertTurn, placeWaiting, saidIn, withoutRanInserts, type HeldInsert } from './inserts';
import { TRANSPORT_PAYLOAD_BUDGET } from './transport-trim';
import { InsertEchoes } from './insert-echoes';
import type { TerminalState } from '../acp/models/terminals';
import type { SessionFailure } from '../acp/models/session';
import type { SessionLiveReply } from './live-reply';
import type { HostTurnEnds } from './host-turn-end';
import type { HostPromptReceipts, PromptTurnReceipts } from './host-prompts';
import type { AgentState } from '../acp/models/agents';
import type { QueuedPrompt } from '../acp/models/prompt';
import type { ToolImage, ToolNode } from '../acp/models/turns/tool-calls';
import { compareTurns, type TranscriptItem, type TranscriptTurn, type TurnPlace } from '../acp/models/turns/turn';
import { messageReferenceId } from '../acp/models/turns/message-reference';
import { turnNames } from './turn-facts';
import { walkTurns, type TurnView } from './turn-view';
import { RECENT_ACTION_MAX_ENTRIES, RECENT_ACTION_WINDOW_MS } from '../acp/recent-actions';
import { findItem, PENDING_RESOLUTION, placing, toolNameIn, TurnFold, type FoldChange, type FoldCheckpoint, type RecentAction, type TurnFoldDeps } from './turn-fold';
import type {
  HeardInput,
  HearInput,
  PendingRequest,
  RecordCursor,
  RecordImageRef,
  RecordResetReason,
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
  TimelineTurnStore,
  TurnPatch
} from './contract';
import { TIMELINE_SEGMENT_TURNS, TIMELINE_SUBAGENT_STEPS, TIMELINE_SUBAGENT_TEXT, undelivered, type JournalFoldChange, type JournalMissing } from './contract';

type PublishedSubagent = {
  source: readonly ToolNode[];
  steps: Map<string, { step: ToolNode; seq: number }>;
  output: string | undefined;
  reasoning: string | undefined;
  /** The publish in which its text last changed. */
  textSeq: number;
};
const NO_STEPS: readonly ToolNode[] = [];

/**
 * A session's folded turns as a timeline reads them (@@@one-fold): the turns in the store and the tail after them,
 * with the record's questions, actions and subagents. Folded here (`TurnFold`), or on another thread and followed.
 */
export interface TurnFeed {
  /**
   * The fold's start-over id (`TurnFold.epoch`): a new one when it started over, and every turn read before is gone.
   * Usually the store's `generation`; a fold that goes on from earlier records' segments (`FoldSegment.base`) keeps
   * their generation and takes a new id here. Not the reader's `RecordCursor.epoch`, which `RecordTimeline` owns.
   */
  readonly epoch: string;
  /** Merged turns in the store; the tail's first turn has this `seq`. */
  readonly storedCount: number;
  /** The turns before this `seq` were let go unwritten, the store having failed: they cannot be read. */
  readonly lostCount: number;
  readonly agents: readonly AgentState[];
  tail(): readonly TranscriptTurn[];
  /** The stored turns at places `from`…`to` (`to` not among them), oldest first: only those are read and sent. */
  turns(from: number, to: number): Promise<TranscriptTurn[]>;
  /** The same turns as `outlineTurn` keeps them. */
  outline(from: number, to: number): Promise<TranscriptTurn[]>;
  /** The newest stored place before `below` whose turn goes by `name` (`turnNames`). */
  place(name: string, below?: number): Promise<number | undefined>;
  /** When the turns of stored segment `index` began, by place. */
  began(index: number): Promise<{ seq: number; from: number | null }[]>;
  /** Which inputs the session's history holds, both sources read to now (@@@one-echo-judgement). */
  hear(inputs: readonly HearInput[]): Promise<HeardInput[]>;
  /** When the turns of each stored segment ended ran (the latest `ranFrom` in it; null: none has a time). */
  segmentEnds(): readonly (number | null)[];
  questions(): ReadonlyMap<string, Settlement>;
  recentActions(): readonly RecentAction[];
  readToolImage(itemId: string, index: number): Promise<ToolImage | null>;
  readRecordedPicture(item: TranscriptItem, index: number): Promise<ToolImage | null>;
  recordedCall(item: TranscriptItem): TranscriptItem | undefined;
  holdsPictures(copy: TranscriptItem): boolean;
  subscribe(listener: (change: FoldChange) => void): () => void;
  catchUp(): Promise<void>;
  /** The record is not written yet (`SessionRecordSource.awaiting`). */
  awaiting(): boolean;
  checkpoint?(): Promise<FoldCheckpoint | null>;
  /** The host's PTY engine ends changed: the fold ends its turns by them. */
  hostEndsChanged?(): void;
  /** The journal holds the line `key` (`gugu:` and the line id its host writes a runtime turn under, `journalLineId`), not stored yet. */
  journaled(key: string): boolean;
  /** The journal turns held for what the record does not hold of them (`FoldChange.missing`). */
  missingRefs?(): readonly JournalMissing[];
  /** The journal lines drawn without some of what they refer to, by key (`TurnFold.partialLines`). */
  partialLines?(): readonly string[];
  /** The runtime's turn: what its person sent, and the agent's ids for its prompts, name the record's copies (`HostPrompts.learn`). */
  learn?(turn: TranscriptTurn): void;
  /** Settles once the feed writes nothing more to the turn store. */
  dispose(): Promise<void>;
}

/** The journal line key its host writes a runtime turn under (`journalLineId`). */
function lineKeyOf(turn: TranscriptTurn): string {
  return `gugu:${turn.id}@${turn.startedAt ?? 0}`;
}

/** The same run of a turn: its id, and when it began (a turn taken back and sent again is another run). */
function sameRun(a: TranscriptTurn, b: TranscriptTurn): boolean {
  return a.id === b.id && a.startedAt === b.startedAt;
}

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
  /** The fold's last checkpoint: read on from its cursors; one that does not hold is a read from the start, only slower. */
  checkpoint?: FoldCheckpoint | null;
  /**
   * 这条会话里记录认出来的提问(AskUserQuestion)宿主能不能代答 —— 宿主按腿与这家的声明算好传进来;
   * 能 ⇒ 提问结算带上整份 `questions`(契约里「有 questions 就能代答」)。
   */
  answerableQuestions?: boolean;
  /** The journal is the session's turns, the record only fills them in (`TurnFoldDeps.journalPrimary`). */
  journalPrimary?: boolean;
  /** Gugu's journal of this session (`sources/gugu-journal.ts`), folded with the record (@@@one-fold). */
  journal?: SessionRecordSource | null;
  /** What the person sent with the prompts the record holds as sent natively (`host-prompts.ts`), kept by the host. */
  hostPrompts?: HostPromptReceipts;
  /** Which turn each prompt the host sent was sent in (`@@@turn-identity`), kept by the host with its receipt. */
  promptTurns?: PromptTurnReceipts;
  /** Where settled turns go (@@@no-resident-turns); without one every turn stays in memory. */
  turnStore?: TimelineTurnStore;
  /** The record and journal as new sources, for folding again once one starts over (`TurnFoldDeps.reopen`); required with a store. */
  reopen?: TurnFoldDeps['reopen'];
};

/**
 * 快照默认取最近多少轮。50 → 20（#3566 审计）：快照是整轮不裁的，一条中等会话 50 轮就是
 * 78KB 一包，而打开会话的首屏只需要最近几轮，更早的走 `getOlder` 懒加载。
 */
const DEFAULT_LIMIT = 20;
/** How many turns past the tail `RecordTimeline.knownPlaces` keeps where it saw: a few pages a reader turns back through. */
const KNOWN_PLACES = 512;
/**
 * How many turns that left the tail `RecordTimeline.leftAt` remembers when they last changed: a reader behind them is
 * sent them read back from the store; one further behind reads a snapshot again.
 */
const LEFT_TURNS = 512;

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
 * 记录源 → `SessionTimeline`, folded here (`TurnFold`). Returns once both sources are read: a record that cannot be
 * found fails loudly, ❌ never a timeline that looks fine and is empty.
 */
export async function createSessionTimeline(source: SessionRecordSource, deps: SessionTimelineDeps): Promise<SessionTimeline> {
  const fold = new TurnFold(source, {
    sessionId: deps.sessionId,
    ...(deps.journal ? { journal: deps.journal } : {}),
    ...(deps.turnStore ? { turnStore: deps.turnStore } : {}),
    ...(deps.reopen ? { reopen: deps.reopen } : {}),
    ...(deps.hostTurnEnds ? { hostTurnEnds: () => deps.hostTurnEnds!.read() } : {}),
    ...(deps.hostPrompts ? { hostPrompts: deps.hostPrompts } : {}),
    ...(deps.promptTurns ? { promptTurns: deps.promptTurns } : {}),
    ...(deps.answerableQuestions ? { answerableQuestions: true } : {}),
    ...(deps.journalPrimary ? { journalPrimary: true } : {}),
    ...(deps.checkpoint ? { checkpoint: deps.checkpoint } : {}),
    ...(deps.readRecordImage ? { readRecordImage: deps.readRecordImage } : {}),
    ...(deps.onError ? { onError: deps.onError } : {}),
    ...(deps.now ? { now: deps.now } : {}),
  });
  try { await fold.begin(); } catch (error) { fold.dispose(); throw error; }
  return createFeedTimeline(fold, deps);
}

/** A timeline over a fold that is folding already (`TurnFeed`): the chat's, following the fold process. */
export function createFeedTimeline(feed: TurnFeed, deps: Omit<SessionTimelineDeps, 'journal' | 'turnStore' | 'checkpoint'>): SessionTimeline {
  return new RecordTimeline(feed, deps);
}

type BatchOptions = { terminalPatch?: boolean; wholeTurns?: boolean };

type Subscriber = {
  cursor: RecordCursor;
  /** A delivery that reads the store, not done yet: the next one goes after it. */
  delivering: Promise<void> | null;
  listener: (result: TimelineAfterResult) => void;
  options: BatchOptions;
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
type QueuedPromptText = Pick<QueuedPrompt, 'id' | 'text' | 'queueEdit' | 'clientMessageId'>;
type Placeholder = HeldInsert['insert'];
/** A view as shown: with the messages waiting to be delivered, as turns, and the ends of the stored segments they stand among. */
type ShownView = TurnView & { readonly epoch: string; readonly waiting: readonly TranscriptTurn[]; readonly ends: readonly (number | null)[] };

/**
 * The timeline of one session for its readers: the folded turns (`TurnFeed`) as they are, and what only the host holds
 * now on top of them: the runtime's turn in progress and the ones it let go of until the journal has them, the messages
 * from other sources and where they stand, the questions as claimed here, the queue, the live reply, terminals. It holds
 * no settled turn of its own: a page is read from the store when it is asked for.
 */
class RecordTimeline implements SessionTimeline {
  private readonly now: () => number;
  private readonly newEpoch: () => string;
  private readonly defaultLimit: number;

  /** Readers' `RecordCursor.epoch`: new per timeline and per reset, never reused across processes (`defaultNewEpoch`). */
  private epochValue: string;
  private seq = 0;
  /** The `TurnFeed.epoch` this timeline's turns are of: when the feed's differs, the timeline starts over (`reset`). */
  private foldEpoch: string;
  /** 上一次发布出去的每一轮，按 id。用来判"这一轮到底变了没有"。 */
  private published = new Map<string, PublishedTurn>();
  /**
   * Running subagents' calls as last published, by launch card (#2500). `source` is the registry's step list the
   * entry was built from: the reducer keeps the list and each untouched step by identity, so an unchanged subagent
   * costs one comparison and a changed one marks only the steps that are new objects.
   */
  private publishedSteps = new Map<string, PublishedSubagent>();
  private removed = new Map<string, number>();
  /** The record's questions as the fold read them, with the host's claims and its runtime's requests on top. */
  private settlements = new Map<string, Settlement>();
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
  private readonly saidListeners = new Set<Parameters<SessionTimeline['onSaid']>[0]>();
  /** When the turns of the segments undelivered messages stand in began (`placeholderPlace`), by segment and its end. */
  private readonly begins = new Map<string, Promise<{ seq: number; from: number | null }[]>>();
  /** Placeholders readers were shown: they stand between turns, never in the store, so one retired is always told as removed. */
  private shownPlaceholders = new Set<string>();
  private readonly ownInsertTurns = new Map<string, { input: Placeholder; turn: TranscriptTurn }>();
  private standalone: Placeholder[] = [];
  /** Those of `standalone` the host placed in a turn that opened over them, by id: the turn (`PlacedInsert.opening`). */
  private openedIn = new Map<string, string>();
  /** The undelivered inserts, oldest first: each drawn among the turns where it was sent (`placeholders`). */
  private undelivered: Placeholder[] = [];
  /** The same, by the id of the turn each is drawn as. */
  private undeliveredTurns = new Map<string, Placeholder>();
  private liveReply: SessionLiveReply | null = null;
  /** The runtime's turn in progress (`syncActiveTurn`): live like the rest of the side channels, never stored. Row 1 of @@@turn-lifecycle (desktop `session-journal.ts`). */
  private runtimeTurn: TranscriptTurn | null = null;
  /** The turns that had ended when the runtime's turn started: none of them is a copy of it (`withoutCopiesOf`). */
  private endedBeforeRuntime: ReadonlySet<string> = new Set();
  /** The runtime's own state of the session (`syncRuntime`); null when no runtime reports on it. Never stored. */
  private runtimeState: Omit<TimelineRuntime, 'activeTurnId'> | null = null;
  private runtimeDirty = false;
  /**
   * The turns the runtime let go of that the fold has not drawn from the journal yet, oldest first: each is shown until
   * it is (`journaled`, or stored: `onFold`), so a turn never leaves the timeline between its runtime letting go and its line being read. One
   * the runtime took back instead of ending (a prompt its agent refused) is never written: it goes when the runtime's
   * turn holds its message (`tookOver`). Row 3 of @@@turn-lifecycle (desktop `session-journal.ts`).
   */
  private heldTurns: DrawnTurn[] = [];
  /** The running turn as its runtime settled it, before the runtime lets go of it (`syncSettledTurn`). */
  private settledRuntimeTurn: TranscriptTurn | null = null;
  /** The runtime's turn, when the fold stored it before the runtime let go of it: it is not held then (`onFold`). */
  private storedRuntimeTurn: string | null = null;
  /** A drawn runtime turn as shown against one reading of the tail (`withRecordedPictures`). */
  private picturedTurns = new WeakMap<TranscriptTurn, { tail: readonly TranscriptTurn[]; value: TranscriptTurn }>();
  private liveReplyDirty = false;
  private terminals: readonly TerminalState[] = [];
  private terminalsDirty = false;
  /** Per terminal: the row last published and the seq it changed at; the order of ids, and the seq that changed at. */
  private publishedTerminals = new Map<string, { terminal: TerminalState; seq: number }>();
  private terminalOrder = '';
  private terminalOrderSeq = 0;
  private liveReplyTimer: ReturnType<typeof setTimeout> | null = null;
  private subscribers = new Set<Subscriber>();
  /** The subagents' calls timed as their steps are first published; the record's own are the fold's. */
  /** 这一代是被什么换掉的。拿旧 epoch 游标来续的人要看到真原因，不是笼统的 epoch_changed。 */
  private lastResetReason: RecordResetReason | null = null;
  private needsPublish = false;
  private disposed = false;
  private readonly stopFeed: () => void;
  private stopHostTurnEnds: (() => void) | undefined;
  /** The tail as last drawn, with what it was drawn from: the live state changes many times a turn, the tail does not. */
  private drawn: { tail: readonly TranscriptTurn[]; live: string; inserts: number; value: TranscriptTurn[] } | null = null;
  private readonly withSeq = placing();
  /**
   * Where the latest turns no longer in the tail were seen (paged, or left for the store), up to `KNOWN_PLACES`: `getOlder`
   * finds its turn by id without a scan. Older ones are found in the store (`storedPlaceOf`).
   */
  private knownPlaces = new Map<string, TurnPlace>();
  /**
   * Turns the fold wrote to the store since the last publish (`FoldChange.left`), by id, published once more as last
   * written (a parked turn may be written again before then).
   */
  private leaving = new Map<string, TranscriptTurn>();
  /**
   * Turns that left the tail, by id: where they are, and the publish they last changed in (up to `LEFT_TURNS`, oldest
   * first). `forgotten`: the latest such publish no longer remembered.
   */
  private leftAt = new Map<string, { seq: number; at: number }>();
  private forgotten = 0;

  constructor(
    private readonly feed: TurnFeed,
    private readonly deps: Omit<SessionTimelineDeps, 'journal' | 'turnStore' | 'checkpoint'>
  ) {
    this.now = deps.now ?? (() => Date.now());
    this.newEpoch = deps.newEpoch ?? defaultNewEpoch;
    this.defaultLimit = deps.defaultLimit ?? DEFAULT_LIMIT;
    this.epochValue = this.newEpoch();
    this.foldEpoch = feed.epoch;
    for (const question of feed.questions().values()) this.settlements.set(question.itemId, question);
    this.stopFeed = feed.subscribe((change) => this.onFold(change));
    const hostEnds = deps.hostTurnEnds;
    this.stopHostTurnEnds = hostEnds?.subscribe(() => {
      this.feed.hostEndsChanged?.();
    });
    this.publish();
  }

  /** The fold read more of either source, or started over. */
  private onFold(change: FoldChange): void {
    if (this.disposed) return;
    if (change.reset || this.feed.epoch !== this.foldEpoch) this.reset(change.reset ?? 'source_replaced');
    else if (change.left) {
      for (const turn of change.left) this.leaving.set(turn.id, turn);
      // The runtime's turns stored now are drawn from the store: the fold stores a turn in the same read that brought its
      // journal line once nothing else is awaited for it, so that line may never stand in the tail (`journaled`).
      const stored = new Set(change.left.map((turn) => turn.id));
      const isStored = (turn: TranscriptTurn) => stored.has(turn.id) || stored.has(`${turn.id}@${turn.startedAt ?? 0}`);
      this.heldTurns = this.heldTurns.filter((held) => !isStored(held.turn));
      if (this.runtimeTurn && isStored(this.runtimeTurn)) this.storedRuntimeTurn = this.runtimeTurn.id;
      // A turn that left is read once more as it was written: a message in it retires its placeholder.
      for (const turn of change.left) this.echoes.read(turn.seq, turn.seq + 1, [turn], (seq) => seq);
    }
    for (const id of change.questions ?? []) this.foldQuestion(id);
    // Told before the publish: the host concludes what was said there, and one publish shows both.
    this.tellSaid(change);
    this.publish();
  }

  private tellSaid({ reset, said = [], unsaid = [] }: FoldChange): void {
    if (!reset && !said.length && !unsaid.length) return;
    for (const listener of [...this.saidListeners]) listener(reset ? null : { said, unsaid });
  }

  onSaid(listener: Parameters<SessionTimeline['onSaid']>[0]): () => void {
    this.saidListeners.add(listener);
    return () => { this.saidListeners.delete(listener); };
  }

  hear(inputs: readonly HearInput[]): Promise<HeardInput[]> { return this.feed.hear(inputs); }

  async findTurn(by: { name: string } | { seq: number }): Promise<TranscriptTurn | undefined> {
    const current = this.currentTurns().filter((turn) => !this.undeliveredTurns.has(turn.id));
    const here = current.findLast((turn) => 'seq' in by ? turn.seq === by.seq : turnNames(turn).includes(by.name));
    if (here) return here;
    const seq = 'seq' in by ? by.seq : await this.feed.place(by.name);
    return seq === undefined ? undefined : (await this.feed.turns(seq, seq + 1))[0];
  }

  /**
   * The record's account of a question, under what was claimed here: a claim stands (`settle`), and learns only that
   * the picker closed (`resultRecorded`); an unclaimed question is as the record has it.
   */
  private foldQuestion(itemId: string): void {
    const read = this.feed.questions().get(itemId);
    if (!read) return;
    const existing = this.settlements.get(itemId);
    if (existing && existing.state !== 'pending') {
      if (read.resultRecorded && existing.questions && !existing.resultRecorded) this.putSettlement({ ...existing, resultRecorded: true });
      return;
    }
    // The same tool call asked with a form and being waited on: that live question is the one to answer.
    if (existing?.origin?.source === 'harness-form') return;
    this.putSettlement(existing ? { ...existing, ...read } : read);
  }

  async archive(): Promise<FoldCheckpoint | null> {
    if (this.disposed) return null;
    return await this.feed.checkpoint?.() ?? null;
  }

  get epoch(): string {
    return this.epochValue;
  }

  async readToolImage(itemId: string, index: number): Promise<ToolImage | null> {
    if (typeof itemId !== 'string' || !Number.isSafeInteger(index) || index < 0) return null;
    // A runtime turn's tool call carries its pictures as refs only; the record's copy of the same call has them.
    for (const { turn } of this.liveTurns()) {
      const item = findItem(turn.items, itemId);
      if (!item || !('toolCallId' in item)) continue;
      const inline = 'images' in item ? item.images?.[index] : undefined;
      if (inline) return inline.data.length <= 8 * 1024 * 1024 ? inline : null;
      return this.feed.readRecordedPicture(item, index);
    }
    return this.feed.readToolImage(itemId, index);
  }

  getCursor(): RecordCursor { return { epoch: this.epochValue, seq: this.seq }; }

  /** The turns as shown now (@@@one-view), and what places the messages that wait among the stored ones. */
  private view(): ShownView {
    return {
      epoch: this.epochValue,
      first: this.feed.lostCount,
      stored: this.feed.storedCount,
      tail: this.currentTurns(),
      waiting: this.waiting(this.undelivered.filter((input) => !this.echoes.has(input.id))),
      ends: this.feed.segmentEnds(),
    };
  }

  /**
   * The newest turns: the tail, and as many stored ones as fill `limit`, read from the store each time
   * (@@@no-resident-turns). All of it is as it stood when asked, the cursor too: what changed while the stored turns
   * were read comes after that cursor.
   */
  async getSnapshot(options?: { limit?: number }): Promise<TimelineSnapshot> {
    const limit = options?.limit ?? this.defaultLimit;
    for (;;) {
      const view = this.view();
      const sides = this.snapshotSides();
      let older: TranscriptTurn[] = [];
      let from = view.stored;
      for (let need = limit - view.tail.length; need > 0 && from > view.first; need = limit - view.tail.length - older.length) {
        const first = Math.max(view.first, from - need);
        older = [...await this.storedPage(view, first, from), ...older];
        from = first;
      }
      if (this.epochValue !== view.epoch) continue;
      // A placeholder among the stored turns whose message was heard meanwhile: no batch would take it back.
      const all = [...older.filter((turn) => !this.hiddenInsert(turn)), ...view.tail];
      const turns = all.slice(placeStart(all, all.length - limit));
      const hasOlder = turns.length < all.length || from > this.feed.lostCount;
      return { ...sides, turns, hasOlder, ...this.olderLost(hasOlder) };
    }
  }

  /** What a snapshot says beside its turns. */
  private snapshotSides(): Omit<TimelineSnapshot, 'turns' | 'hasOlder' | 'olderLost'> {
    return {
      cursor: { epoch: this.epochValue, seq: this.seq },
      settlements: [...this.settlements.values()],
      ...this.recentActionsSnapshot(),
      queuedPrompts: [...this.queued],
      liveReply: this.liveReply,
      terminals: this.terminals,
      subagents: this.subagentSteps(null),
      ...this.runtimeSnapshot()
    };
  }

  getSettlements(): readonly Settlement[] { return [...this.settlements.values()]; }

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
   * 那样翻出来的是错位的一段而不是更早的一段。Of the turns before the tail, those of the page are read from the store.
   */
  async getOlder(input: { beforeTurnId: string; limit?: number; until?: string }): Promise<TimelineOlderResult> {
    const { until } = input;
    // Back to a turn: as far as it lies, up to `READ_TO_TURNS`.
    const limit = until === undefined ? input.limit ?? this.defaultLimit : READ_TO_TURNS;
    const reached = (turn: TranscriptTurn) => turn.id === until || turn.items.some((item) => item.id === until || messageReferenceId(turn, item.id) === until);
    const epoch = this.epochValue;
    for (;;) {
      const view = this.view();
      const at = view.tail.findIndex((turn) => turn.id === input.beforeTurnId);
      const before = at >= 0 ? view.tail[at]! : this.knownPlaces.get(input.beforeTurnId) ?? await this.storedPlaceOf(input.beforeTurnId);
      // 基准轮已经不在这份时间线里（分叉/回滚掉了）：如实说「前面没有了」，❌ 不退回去从头给一段 —— 那一段接不到手里那份上。
      if (before === undefined) return { epoch, turns: [], hasOlder: false };
      const precedes = (turn: TranscriptTurn) => compareTurns(turn, before) < 0;
      // A stored turn's page ends at its place: only the messages waiting right before it stand there with it.
      let turns = before.seq < view.stored ? (await this.storedPage(view, before.seq, before.seq, true)).filter(precedes) : view.tail.filter(precedes);
      let from = Math.min(before.seq, view.stored);
      let found = until === undefined ? -1 : turns.findLastIndex(reached);
      const target = until === undefined || found >= 0 ? undefined : await this.feed.place(until, from);
      while (found < 0 && turns.length < limit && from > view.first) {
        const first = Math.max(view.first, from - (limit - turns.length), target ?? 0);
        const read = await this.storedPage(view, first, from);
        if (until !== undefined) found = read.findLastIndex(reached);
        turns = [...read, ...turns];
        from = first;
      }
      if (this.epochValue !== epoch) return { epoch: this.epochValue, turns: [], hasOlder: false };
      // A page has no cursor: a turn come meanwhile before a message that waits is told to a reader only here (what a
      // batch brings from before its window it lets go), so the page is of a view that still stands.
      if (before.seq >= view.stored && view.stored !== this.feed.storedCount) continue;
      return this.olderPage(turns, found, limit, from);
    }
  }

  private olderPage(turns: TranscriptTurn[], found: number, limit: number, from: number): TimelineOlderResult {
    // A placeholder already collected can have been retired while the page was read.
    const visible = turns.filter(turn => !this.hiddenInsert(turn));
    const page = visible.slice(placeStart(visible, found >= 0 ? found : visible.length - limit));
    for (const turn of page) if (turn.seq < this.feed.storedCount) this.knowPlace(turn.id, turn);
    const hasOlder = visible.length > page.length || from > this.feed.lostCount;
    return { epoch: this.epochValue, turns: page, hasOlder, ...this.olderLost(hasOlder) };
  }

  /** Reaching back as far as there is, a reader is told when turns before were let go: the session did not start there. */
  private olderLost(hasOlder: boolean): { olderLost?: true } {
    return !hasOlder && this.feed.lostCount > 0 ? { olderLost: true } : {};
  }

  /** Every turn once, oldest first, as they stood when asked (@@@one-view), however far the session runs on meanwhile. */
  pages(options: { outline?: boolean } = {}): AsyncIterable<TranscriptTurn[]> {
    const view = this.view();
    const outline = options.outline === true;
    return walkTurns(view, outline ? OUTLINE_PAGE_TURNS : PAGE_TURNS, async (from, to) => {
      const turns = await this.storedPage(view, from, to, false, outline);
      if (this.epochValue !== view.epoch) throw new Error('The session record was replaced while its turns were read');
      // A message gives way to the turn of this view that holds it, told late; not to a later one, which is not walked.
      return turns.filter((turn) => {
        const input = this.undeliveredTurns.get(turn.id);
        return !input || !this.echoes.hasBefore(input.id, view.stored);
      });
    });
  }

  /**
   * The stored turns at places `from`…`to` as shown: the messages that were not delivered stand among them where they
   * were sent. One stands before the turn whose place it has; `through`: those waiting before the turn at `to` too.
   */
  private async storedPage(view: ShownView, from: number, to: number, through = false, outline = false): Promise<TranscriptTurn[]> {
    const [turns, places] = await Promise.all([from === to ? [] : outline ? this.feed.outline(from, to) : this.feed.turns(from, to), this.placeholderPlaces(view, from, through ? to + 1 : to)]);
    const own = view.waiting.filter(({ id }) => {
      const at = places.get(id);
      return at !== undefined && at >= from && (at < to || (through && at === to));
    });
    for (const { id } of own) this.shownPlaceholders.add(id);
    return placeAmong(turns, own, from);
  }

  /** Where the messages waiting in the segments of places `from`…`to` stand, by the id of the turn each is drawn as. */
  private async placeholderPlaces({ waiting, ends }: ShownView, from: number, to: number): Promise<Map<string, number>> {
    const places = new Map<string, number>();
    for (const turn of waiting) {
      const segment = placeholderSegment(turn.startedAt, ends);
      if (segment === null || segment < segmentOf(from) || segment > segmentOf(to - 1)) continue;
      places.set(turn.id, await this.placeholderPlace(turn.startedAt, segment, ends));
    }
    return places;
  }

  /** The place a message sent at `sentAt` has among the stored turns: that of the first turn of `segment` begun after it. */
  private async placeholderPlace(sentAt: number | undefined, segment: number, ends: readonly (number | null)[]): Promise<number> {
    const key = `${segment}@${ends[segment]}`;
    let begins = this.begins.get(key);
    if (!begins) {
      this.begins.set(key, begins = this.feed.began(segment));
      begins.catch(() => this.begins.delete(key));
    }
    return (await begins).find((one) => one.from !== null && one.from > (sentAt ?? Infinity))?.seq ?? (segment + 1) * TIMELINE_SEGMENT_TURNS;
  }

  /** Where a stored turn found by id stands, or an undelivered message drawn among the stored turns. */
  private async storedPlaceOf(turnId: string): Promise<TurnPlace | undefined> {
    const waiting = this.undeliveredTurns.get(turnId);
    if (waiting) {
      const ends = this.feed.segmentEnds();
      const segment = placeholderSegment(waiting.sentAt, ends);
      return segment === null ? undefined : { seq: await this.placeholderPlace(waiting.sentAt, segment, ends), ahead: this.undelivered.indexOf(waiting) + 1 };
    }
    const seq = await this.feed.place(turnId);
    return seq === undefined ? undefined : { seq };
  }

  async getAfter(cursor: RecordCursor, options: BatchOptions = {}): Promise<TimelineAfterResult> {
    const reason = this.resetFor(cursor);
    if (reason) return { ok: false, reset: reason, snapshot: await this.getSnapshot() };
    const batch = this.batchAfter(cursor.seq, options);
    // Turns that left the tail after the cursor, read back from the store as they were written.
    const left = [...this.leftAt].filter(([id, { at }]) => at > cursor.seq && !this.published.has(id));
    const read = left.length ? await this.storedTurns(left.map(([, { seq }]) => seq)) : [];
    if (this.epochValue !== batch.cursor.epoch) return { ok: false, reset: this.lastResetReason ?? 'epoch_changed', snapshot: await this.getSnapshot() };
    const turns = [...read.filter((turn) => left.some(([id]) => id === turn.id)).map(wholePatch), ...batch.turns].sort(compareTurns);
    if (!this.fitsPage(turns)) return { ok: false, reset: 'gap_too_large', snapshot: await this.getSnapshot() };
    return { ok: true, batch: { ...batch, turns } };
  }

  /**
   * What a reader at `cursor` is sent now, when nothing needs reading from the store: null when it does (a reset's
   * snapshot, turns that left the tail since).
   */
  private afterNow(cursor: RecordCursor, options: BatchOptions): TimelineAfterResult | null {
    if (this.resetFor(cursor)) return null;
    for (const [id, { at }] of this.leftAt) if (at > cursor.seq && !this.published.has(id)) return null;
    const batch = this.batchAfter(cursor.seq, options);
    return this.fitsPage(batch.turns) ? { ok: true, batch } : null;
  }

  private fitsPage(turns: readonly TurnPatch[]): boolean {
    if (turns.length <= this.defaultLimit) return true;
    // A new turn before waiting inputs moves each input one place. A reset would send the inputs
    // again, hiding the new turn and discarding any pages the reader loaded. Only their positions
    // travel here. Keep full updates within a page and the expanded patch list within its byte budget.
    let left = this.defaultLimit;
    for (const patch of turns) {
      if (!patch.items.length && patch.itemIds.length === 1 && this.ownInsertTurns.get(patch.itemIds[0]!)?.turn.id === patch.id) continue;
      if (--left < 0) return false;
    }
    return new TextEncoder().encode(JSON.stringify(turns)).byteLength <= TRANSPORT_PAYLOAD_BUDGET;
  }

  /** Why a reader at `cursor` reads a snapshot again; null: it can be sent what changed since. */
  private resetFor(cursor: RecordCursor): RecordResetReason | null {
    if (cursor.epoch !== this.epochValue) return this.lastResetReason ?? 'epoch_changed';
    // 游标比我还新 = 对面记着一段我没有的历史（宿主重开过、状态回退过）。
    if (cursor.seq > this.seq) return 'cursor_ahead';
    // Turns left the tail after it that are no longer remembered.
    if (cursor.seq < this.forgotten) return 'gap_too_large';
    return null;
  }

  /** The stored turns at these places, those next to each other read together. */
  private async storedTurns(seqs: readonly number[]): Promise<TranscriptTurn[]> {
    const sorted = [...new Set(seqs)].sort((a, b) => a - b);
    const out: TranscriptTurn[] = [];
    for (let at = 0; at < sorted.length;) {
      let end = at + 1;
      while (end < sorted.length && sorted[end] === sorted[end - 1]! + 1) end += 1;
      out.push(...await this.feed.turns(sorted[at]!, sorted[end - 1]! + 1));
      at = end;
    }
    return out;
  }

  subscribe(
    cursor: RecordCursor | null,
    listener: (result: TimelineAfterResult) => void,
    options: BatchOptions = {}
  ): () => void {
    const start = cursor ?? { epoch: this.epochValue, seq: 0 };
    const subscriber: Subscriber = { cursor: start, listener, options, delivering: null };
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
    // Every runtime update brings the full request list, even a single new token.
    if (this.dirtySettlements.size > 0) this.publish();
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
    // One the host placed in a turn that opened over it stands on its own here until this timeline has that turn.
    const opening = inserts.filter(({ insert, place }) => place?.opening && !undelivered(insert));
    this.openedIn = new Map(opening.map(({ insert, place }) => [insert.id, place!.turn]));
    // One the history shows is drawn there, and one it has not been looked through for yet may be (`InHistory`).
    const own = inserts.flatMap(({ insert, place }) => insert.inHistory || (place && !this.openedIn.has(insert.id)) ? [] : [insert]);
    const ids = new Set(own.map(input => input.id));
    for (const id of this.ownInsertTurns.keys()) if (!ids.has(id)) this.ownInsertTurns.delete(id);
    this.standalone = own.filter(input => !undelivered(input));
    const failed = own.filter(input => undelivered(input)).sort((a, b) => (a.sentAt ?? Infinity) - (b.sentAt ?? Infinity));
    this.echoes.sync(own);
    if (failed.length !== this.undelivered.length || failed.some((input, index) => this.undelivered[index] !== input)) {
      this.undelivered = failed;
      this.undeliveredTurns = new Map(failed.map((input) => [this.ownInsertTurn(input).id, input]));
      this.knownPlaces.clear();
    }
    this.drawn = null;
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
    // @@@terminal-identity - told on every change of the session, with each unchanged terminal the same object
    // (`TerminalLiveRegistry`, kept by the replica's patches): only a new one is read. ❌ Serialising them to compare,
    // which re-encodes megabytes of output for every streamed delta.
    if (this.disposed || isDeepEqual(this.terminals, terminals)) return;
    this.terminals = terminals;
    this.terminalsDirty = true;
    this.publish();
  }

  syncActiveTurn(turn: TranscriptTurn | null): void {
    if (this.disposed) return;
    const prior = this.runtimeTurn;
    if (prior === turn) return;
    const moved = turn?.id !== prior?.id;
    if (moved && prior && prior.id !== this.storedRuntimeTurn) {
      const settled = this.settledRuntimeTurn && sameRun(this.settledRuntimeTurn, prior) ? this.settledRuntimeTurn : prior;
      this.heldTurns.push({ turn: settled, before: this.endedBeforeRuntime, until: this.now() });
    }
    if (moved) this.settledRuntimeTurn = null;
    if (moved) this.storedRuntimeTurn = null;
    if (turn && moved) {
      const before = endedTurnIds(this.feed.tail());
      // When the host attaches after the record was read, the record may already have closed its
      // receipt-named copy of this still-running turn. That copy is not a turn before it.
      before.delete(turn.id);
      this.endedBeforeRuntime = before;
    }
    this.runtimeTurn = turn;
    if (moved && this.runtimeState) this.runtimeDirty = true;
    if (turn) this.feed.learn?.(turn);
    // @@@runtime-wakes-record - a turn starting, ending or getting a new item is when its record changes: the first
    // file of a record not written yet (`awaiting`), another file it goes on in, a child's. The runtime says so itself,
    // so finding those never rests on a directory notification alone.
    if (moved || turn?.items.length !== prior?.items.length) this.readToNow(this.feed.awaiting());
    this.publish();
  }

  /**
   * The runtime's turn as the runtime settled it (its outcome, as the journal will have it): a turn it let go of is drawn
   * so from then on, not as the last frame it streamed, which has no ending (stopped before a word, that frame drew no
   * row at all until the journal brought the stop line). The runtime's commit and its running turn going come by two
   * channels, either first.
   */
  syncSettledTurn(turn: TranscriptTurn): void {
    if (this.disposed || (!turn.outcome && turn.endedAt === undefined)) return;
    const held = this.heldTurns.findIndex((one) => sameRun(one.turn, turn));
    if (held >= 0) {
      this.heldTurns[held] = { ...this.heldTurns[held]!, turn };
      this.publish();
    } else if (this.runtimeTurn && sameRun(this.runtimeTurn, turn)) {
      this.settledRuntimeTurn = turn;
    }
  }

  /** Has the fold read both sources as written by now: a turn that ended is in the journal from here on. */
  private readToNow(awaiting: boolean): void {
    void this.feed.catchUp().catch((error: unknown) => {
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
      this.liveReplyTimer ??= setTimeout(() => {
        this.liveReplyTimer = null;
        // Another update may already have published this text during the same window.
        if (this.liveReplyDirty) this.publish();
      }, 100);
    } else {
      if (this.liveReplyTimer) clearTimeout(this.liveReplyTimer);
      this.liveReplyTimer = null;
      this.publish();
    }
  }

  async catchUp(): Promise<void> {
    await this.feed.catchUp();
  }

  /**
   * 记录里这道提问还没有结果。只看记录:有 `questions` 的是记录认出来、宿主能代答的提问,
   * 结果一到就记 `resultRecorded` —— 认领(`settle`)不算结果,认领了选择器也还开着。
   */
  watchJournal(listener: (change: JournalFoldChange) => void): () => void {
    return this.feed.subscribe((change) => {
      const stored = change.left?.map((turn) => `${turn.id}@${turn.startedAt ?? 0}`);
      if (change.missing?.length || stored?.length) listener({ ...(change.missing?.length ? { missing: change.missing } : {}), ...(stored?.length ? { stored } : {}) });
    });
  }

  journalMissing(): readonly JournalMissing[] {
    return this.feed.missingRefs?.() ?? [];
  }

  journalHolds(lineId: string): boolean {
    return this.feed.journaled(`gugu:${lineId}`);
  }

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

  dispose(): Promise<void> {
    this.stopHostTurnEnds?.();
    this.stopHostTurnEnds = undefined;
    if (this.liveReplyTimer) clearTimeout(this.liveReplyTimer);
    this.liveReplyTimer = null;
    this.disposed = true;
    this.subscribers.clear();
    this.saidListeners.clear();
    this.stopFeed();
    return this.feed.dispose();
  }

  // ─── 内部 ──────────────────────────────────────────────────────────────────

  private putSettlement(settlement: Settlement): void {
    this.settlements.set(settlement.itemId, settlement);
    this.dirtySettlements.add(settlement.itemId);
  }

  /** The fold started over: a new epoch, and what was published of the old one is gone. */
  private reset(reason: Extract<RecordResetReason, 'source_replaced' | 'source_unreadable'>): void {
    this.epochValue = this.newEpoch();
    this.foldEpoch = this.feed.epoch;
    this.lastResetReason = reason;
    this.seq = 0;
    this.echoes.reset();
    this.begins.clear();
    this.shownPlaceholders = new Set();
    this.published = new Map();
    this.publishedSteps = new Map();
    this.removed = new Map();
    // The record's questions are read again with it; the runtime's requests are synced again by the host.
    this.settlements = new Map([...this.feed.questions()].map(([id, one]) => [id, one]));
    this.settlementSeq = new Map();
    this.dirtySettlements = new Set();
    // 换代后这张表也清空:宿主下一次同步会把当前全集重新报一遍。留着旧 id 只会让
    // 「这次没报 ⇒ 撤销」在一份还没被同步过的新代上误开火。
    this.liveItemIds = new Set();
    this.knownPlaces = new Map();
    this.leaving = new Map();
    this.leftAt = new Map();
    this.forgotten = 0;
    this.drawn = null;
    this.needsPublish = true;
  }

  /**
   * The runtime's turns: the ones it let go of that the journal does not draw whole yet, then the one it runs. A journal
   * line whose references the record does not hold yet is drawn without them (`partialLines`): left out while the record
   * may still catch up, then as "not here" lines until the host fills them from this copy (`@@@journal-fill`; a stopped
   * Codex turn's record ends it before it writes the reply). The copy stays drawn until the line is whole, or the reply
   * goes, or is swapped for those lines, and comes back. A reference nothing will fill (`final`) leaves the line whole.
   */
  private liveTurns(): DrawnTurn[] {
    const runtime = this.runtimeTurn;
    if (this.heldTurns.length > 0) {
      const partial = new Set(this.feed.partialLines?.() ?? []);
      this.heldTurns = this.heldTurns.filter((held) => {
        if (runtime && tookOver(runtime, held.turn)) return false;
        const key = lineKeyOf(held.turn);
        return !this.feed.journaled(key) || partial.has(key);
      });
    }
    return [...this.heldTurns, ...(runtime ? [{ turn: runtime, before: this.endedBeforeRuntime }] : [])];
  }

  private currentTurns(): TranscriptTurn[] {
    const all = this.liveTurns();
    this.echoes.running(all.map(one => one.turn));
    const fold = this.drawnTail(all);
    // A held turn whose line the tail holds already, not whole yet, is drawn in that line's place: turns may have come
    // after it since, and drawn among the runtime's turns it would stand after them.
    const journaled = new Map(this.heldTurns.filter((held) => this.feed.journaled(lineKeyOf(held.turn))).map((held) => [held.turn.id, held.turn]));
    const inPlace = new Set(fold.filter((turn) => journaled.has(turn.id)).map((turn) => turn.id));
    const tail = inPlace.size === 0 ? fold : fold.map((turn) => inPlace.has(turn.id)
      ? this.withSeq(this.withInsertsOf(this.withRecordedPictures(journaled.get(turn.id)!)), turn.seq) : turn);
    const live = inPlace.size === 0 ? all : all.filter((one) => one.turn === this.runtimeTurn || !inPlace.has(one.turn.id));
    const heldCount = live.length - (this.runtimeTurn ? 1 : 0);
    // An insert that came while nothing ran is a turn of its own until the agent's turn that took it has it. It stands
    // after the turns that had ended by then, before the turn that runs now. It is nobody's copy, and nothing is its.
    // One the running turn opened over stands in that turn (`placeWaiting`).
    const opened = this.openedOver();
    const here = (id: string) => opened === this.inserts ? this.openedIn.get(id) : opened.find((one) => one.insert.id === id)?.place?.turn;
    const own = this.standalone.filter(input => !this.echoes.has(input.id) && !all.some((one) => one.turn.id === here(input.id))).map(input => this.ownInsertTurn(input));
    // An undelivered message is nobody's copy: the runtime's turns replace their copies among the others only.
    const pending = this.undeliveredTurns;
    const others = pending.size ? tail.filter((turn) => !pending.has(turn.id)) : tail;
    const drawn = withDrawnTurns(others, live.map((one) => ({ ...one, turn: this.withInsertsOf(this.withRecordedPictures(one.turn), one.turn === this.runtimeTurn ? opened : this.inserts) })));
    const running = drawn.splice(drawn.length - live.length);
    const placed = others === tail ? drawn : byPlace(drawn, tail.filter((turn) => pending.has(turn.id)));
    const shown = [...placed, ...running.slice(0, heldCount), ...own, ...running.slice(heldCount)];
    // The runtime's turns come numbered by the runtime: each takes the place after the turn before it.
    for (let index = placed.length; index < shown.length; index += 1) {
      shown[index] = this.withSeq(shown[index]!, nextSeqAfter(shown[index - 1], this.feed.storedCount));
    }
    return shown;
  }

  /**
   * The fold's tail as shown: a message the person sent while held and that a restart copied as a turn of its own steps
   * aside once the turn it went into is drawn (`withoutRanInserts`), and the messages that were not delivered stand
   * among the turns where they were sent.
   */
  private drawnTail(live: readonly DrawnTurn[]): TranscriptTurn[] {
    const tail = this.feed.tail();
    const said = live.flatMap(({ turn }) => saidIn(turn)).join('\n');
    const kept = this.drawn;
    if (kept && kept.tail === tail && kept.live === said && kept.inserts === this.insertsRevision) {
      return kept.value.filter((turn) => !this.hiddenInsert(turn));
    }
    const shown = withoutRanInserts(tail, said ? said.split('\n') : []);
    this.echoes.read(this.feed.storedCount, Infinity, shown, (seq) => seq);
    const own = this.undelivered.filter((input) => placeholderSegment(input.sentAt, this.feed.segmentEnds()) === null);
    const value = placeAmong(shown, this.waiting(own), this.feed.storedCount);
    this.drawn = { tail, live: said, inserts: this.insertsRevision, value };
    return value.filter((turn) => !this.hiddenInsert(turn));
  }

  private noteShown(id: string): void {
    if (this.undeliveredTurns.has(id)) this.shownPlaceholders.add(id);
  }

  /** A placeholder still drawn: its message is still undelivered and nothing echoes it. */
  private shownPlaceholder(id: string): boolean {
    const input = this.undeliveredTurns.get(id);
    return !!input && !this.echoes.has(input.id);
  }

  private hiddenInsert(turn: TranscriptTurn): boolean {
    const input = this.undeliveredTurns.get(turn.id);
    return !!input && this.echoes.has(input.id);
  }

  /** Undelivered messages as turns, each with its rank among them all. */
  private waiting(own: readonly Placeholder[]): TranscriptTurn[] {
    return own.map((input) => ({ ...this.ownInsertTurn(input), ahead: this.undelivered.indexOf(input) + 1 }));
  }

  private ownInsertTurn(input: Placeholder): TranscriptTurn {
    const known = this.ownInsertTurns.get(input.id);
    if (known?.input === input) return known.turn;
    const turn = insertTurn(input);
    this.ownInsertTurns.set(input.id, { input, turn });
    return turn;
  }

  /** The inserts, those the running turn opened over placed in it also before the host says so (the two come by separate channels). */
  private openedOver(): readonly HeldInsert[] {
    const turn = this.runtimeTurn;
    const waiting = turn && this.standalone.some((input) => !this.openedIn.has(input.id) && !this.echoes.has(input.id) && (input.sentAt ?? -Infinity) > (turn.startedAt ?? Infinity));
    return waiting ? placeWaiting(turn, this.inserts) : this.inserts;
  }

  /** A runtime turn as drawn among the inserts (`drawnWith`); the same object while neither changes. */
  private withInsertsOf(turn: TranscriptTurn, inserts = this.inserts): TranscriptTurn {
    if (inserts.length === 0) return turn;
    const kept = inserts === this.inserts ? this.insertedTurns.get(turn) : undefined;
    if (kept?.revision === this.insertsRevision) return kept.value;
    const value = drawnWith(turn, inserts,
      (insert) => this.deps.onError?.(new Error(`timeline: the item insert ${insert.id} stood after is gone from turn ${turn.id}`)));
    if (inserts === this.inserts) this.insertedTurns.set(turn, { revision: this.insertsRevision, value });
    return value;
  }

  /**
   * @@@runtime-pictures-follow-record - a runtime turn carries its tools' pictures as refs only, and only the record's
   * copy of the same tool call can be read (`TurnFeed.readRecordedPicture`). A ref is shown once that copy holds its
   * picture, so a tile reads when its item gains the ref, and a picture the record has not written yet is on its way.
   */
  private withRecordedPictures(turn: TranscriptTurn): TranscriptTurn {
    const tail = this.feed.tail();
    const kept = this.picturedTurns.get(turn);
    if (kept?.tail === tail) return kept.value;
    const items = this.withReadableRefs(turn.items);
    const value = items ? { ...turn, items } : turn;
    this.picturedTurns.set(turn, { tail, value });
    return value;
  }

  private withReadableRefs(items: readonly TranscriptItem[]): TranscriptItem[] | null {
    let changed = false;
    const next = items.map((item) => {
      let out = item;
      if (item.kind === 'tool-group') {
        const children = this.withReadableRefs(item.children);
        if (children) out = { ...item, children } as TranscriptItem;
      } else if ('imageRefs' in item && item.imageRefs?.length && !item.images?.length) {
        const copy = this.feed.recordedCall(item);
        if (!copy || !this.feed.holdsPictures(copy)) {
          const { imageRefs: _refs, ...rest } = item;
          out = rest as TranscriptItem;
        }
      }
      if (out !== item) changed = true;
      return out;
    });
    return changed ? next : null;
  }

  /** A turn left the tail for the store: remembered where it is and when it last changed (`leftAt`). */
  private leaveTail(id: string, seq: number, at: number): void {
    this.leftAt.delete(id);
    this.leftAt.set(id, { seq, at });
    if (this.leftAt.size <= LEFT_TURNS) return;
    const [oldest, { at: was }] = this.leftAt.entries().next().value!;
    this.leftAt.delete(oldest);
    this.forgotten = Math.max(this.forgotten, was);
  }

  private knowPlace(id: string, { seq, ahead }: TurnPlace): void {
    this.knownPlaces.delete(id);
    this.knownPlaces.set(id, { seq, ahead });
    if (this.knownPlaces.size > KNOWN_PLACES) this.knownPlaces.delete(this.knownPlaces.keys().next().value!);
  }

  /**
   * 把当前状态与上一次发布的比一遍，有差就 seq+1 并推给订阅者。
   *
   * 增量以**轮**为单位整轮替换：每一轮带着自己的完整当前状态，所以同一批应用两次结果一样 ——
   * 手机侧因此不需要任何"这条增量是不是重复了"的判断，重连时重放一段旧增量也无害。
   */
  private publish(): void {
    if (this.disposed) return;
    const turns = this.currentTurns();
    this.cancelRequestsFromEndedTurns(turns);
    const nextSeq = this.seq + 1;
    const dirty = this.needsPublish || this.dirtySettlements.size > 0 || this.liveDirty();
    // Turns that went to the store are published once more as they were written, then let go.
    const shown = new Set(turns.map((turn) => turn.id));
    const leaving = [...this.leaving.values()].filter((turn) => !shown.has(turn.id));
    // One the runtime still draws has not left yet: it waits for the publish that no longer shows it.
    this.leaving = new Map([...this.leaving].filter(([id]) => shown.has(id)));

    // 先把要变的都算出来放一边，确认真有变化才提交 —— seq 只在有变化时前进。
    const { staged, alive } = this.stagePublishedTurns([...leaving, ...turns], nextSeq);
    const { stagedSteps, running } = this.stagePublishedSubagents(nextSeq);
    const settledSubagents = [...this.publishedSteps.keys()].filter((id) => !running.has(id));
    // A turn that left the tail for the store was published as it was: a client holding it keeps it.
    const stored = this.feed.storedCount;
    // Gone: a tail turn (a fork or rollback), or a placeholder whose message was echoed, delivered or taken back.
    const gone = [...[...this.published].filter(([id, entry]) => !alive.has(id) && entry.turn.seq >= stored).map(([id]) => id),
      ...[...this.shownPlaceholders].filter((id) => !alive.has(id) && !this.shownPlaceholder(id))];
    for (const [id, entry] of this.published) {
      if (alive.has(id) || entry.turn.seq >= stored) continue;
      this.published.delete(id);
      this.knowPlace(id, entry.turn);
    }
    // @@@remember-left - before the return below: a turn stored as it was published changes nothing here, and a reader
    // that was away is still sent it only through `leftAt`.
    for (const turn of leaving) this.leaveTail(turn.id, turn.seq, (staged.get(turn.id) ?? this.published.get(turn.id)!).touchedSeq);
    if (!dirty && staged.size === 0 && stagedSteps.size === 0 && settledSubagents.length === 0 && gone.length === 0) return;

    this.seq = nextSeq;
    for (const [id, entry] of staged) {
      this.published.set(id, entry);
      this.removed.delete(id);
      this.noteShown(id);
    }
    for (const id of gone) {
      // 轮消失只可能来自分叉/回滚：得显式告诉手机把它抹掉，否则它会永远挂在那儿。
      this.published.delete(id);
      this.shownPlaceholders.delete(id);
      this.removed.set(id, nextSeq);
    }
    for (const [id, entry] of stagedSteps) this.publishedSteps.set(id, entry);
    for (const id of settledSubagents) this.publishedSteps.delete(id);
    this.stampSides(nextSeq);

    for (const subscriber of [...this.subscribers]) this.deliver(subscriber);
  }

  /** The settlements and side channels that changed, stamped with the publish that carries them. */
  private stampSides(nextSeq: number): void {
    for (const id of this.dirtySettlements) this.settlementSeq.set(id, nextSeq);
    this.dirtySettlements.clear();
    if (this.terminalsDirty) this.stampTerminals(nextSeq);
    this.queuedDirty = false;
    this.liveReplyDirty = false;
    this.terminalsDirty = false;
    this.runtimeDirty = false;
    this.needsPublish = false;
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
      if (prior && prior.turn === turn) continue;
      const { items, touched } = stagePublishedItems(turn.items, prior?.items, nextSeq);
      const metaSeq = prior && JSON.stringify(turnMeta(prior.turn)) === JSON.stringify(turnMeta(turn)) ? prior.metaSeq : nextSeq;
      const orderSeq = prior && sameOrder(prior.turn.items, turn.items) ? prior.orderSeq : nextSeq;
      if (!touched && metaSeq !== nextSeq && orderSeq !== nextSeq && prior) {
        // The same turn in a new object (folded again, placed again): keep this object, so the next publish skips it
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
    for (const agent of this.feed.agents) {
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
    }
    return steps;
  }

  /** Which terminals changed in this publish (by content, @@@terminal-identity), and whether their order or membership did. */
  private stampTerminals(seq: number): void {
    const alive = new Set<string>();
    for (const terminal of this.terminals) {
      alive.add(terminal.terminalId);
      if (!isDeepEqual(this.publishedTerminals.get(terminal.terminalId)?.terminal, terminal)) this.publishedTerminals.set(terminal.terminalId, { terminal, seq });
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

  /**
   * Sends a subscriber what changed since its cursor: at once when that is all in memory, else once the store is read,
   * each delivery after the one before.
   */
  private deliver(subscriber: Subscriber): void {
    if (!subscriber.delivering) {
      const now = this.afterNow(subscriber.cursor, subscriber.options);
      if (now) { this.send(subscriber, now); return; }
    }
    const delivering = (subscriber.delivering ?? Promise.resolve()).then(async () => {
      if (this.disposed || !this.subscribers.has(subscriber)) return;
      const result = await this.getAfter(subscriber.cursor, subscriber.options);
      // A reader can move to another record during the read. Neither the old page nor its error belongs there.
      if (this.subscribers.has(subscriber)) this.send(subscriber, result);
    }).catch((error: unknown) => {
      if (this.subscribers.has(subscriber)) this.deps.onError?.(error);
    }).finally(() => {
      if (subscriber.delivering === delivering) subscriber.delivering = null;
    });
    subscriber.delivering = delivering;
  }

  private send(subscriber: Subscriber, result: TimelineAfterResult): void {
    if (result.ok && result.batch.cursor.seq === subscriber.cursor.seq
      && !result.batch.turns.length && !result.batch.removedTurnIds.length && !result.batch.settlements.length) return;
    subscriber.cursor = result.ok ? result.batch.cursor : result.snapshot.cursor;
    subscriber.listener(result);
  }

  private batchAfter(seq: number, { terminalPatch, wholeTurns }: BatchOptions): TimelineBatch {
    const turns: TurnPatch[] = [];
    for (const entry of this.published.values()) {
      if (entry.touchedSeq <= seq) continue;
      if (wholeTurns) { turns.push(wholePatch(entry.turn)); continue; }
      const { items: _items, ...meta } = entry.turn;
      const itemIds = entry.turn.items.map((item) => item.id);
      const changedItems: TranscriptItem[] = [];
      for (const id of itemIds) {
        const published = entry.items.get(id);
        if (published && published.seq > seq) changedItems.push(published.item);
      }
      turns.push({ ...meta, itemIds, items: changedItems });
    }
    turns.sort(compareTurns);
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

  /** The record's actions (the fold's, its subagents' among them): the newest in the window, and the last time. */
  private recentActionsSnapshot(): { recentActions: string[]; lastActionAt: number | null } {
    const now = this.now();
    const entries = [...this.feed.recentActions()].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
    const latest = entries.at(-1);
    const recent = entries
      .filter((entry) => now - entry.at <= RECENT_ACTION_WINDOW_MS)
      .slice(-RECENT_ACTION_MAX_ENTRIES);
    return { recentActions: recent.map((entry) => entry.name), lastActionAt: latest?.at ?? null };
  }
}


/**
 * `turns` (one stretch of the timeline, by seq, starting at seq `from`) with the undelivered messages drawn there (`own`,
 * oldest first): each before the first turn that began after it was sent, by the same device's clock (`ranFrom`); after
 * them all when none did. A message takes the seq of the turn it stands before (`ahead`), so no turn's place moves.
 */
function placeAmong(turns: readonly TranscriptTurn[], own: readonly TranscriptTurn[], from: number): TranscriptTurn[] {
  if (own.length === 0) return [...turns];
  const out: TranscriptTurn[] = [];
  let next = 0;
  const place = (count: number, seq: number) => {
    for (const turn of own.slice(next, next += count)) out.push({ ...turn, seq });
  };
  for (const turn of turns) {
    const began = ranFrom(turn);
    let count = 0;
    while (began !== undefined && next + count < own.length && (ranFrom(own[next + count]!) ?? Infinity) < began) count += 1;
    place(count, turn.seq);
    out.push(turn);
  }
  place(own.length - next, nextSeqAfter(turns.at(-1), from));
  return out;
}

/** The stored segment a message sent at `sentAt` is drawn in: the first that ran past it; null: the tail. */
function placeholderSegment(sentAt: number | undefined, ends: readonly (number | null)[]): number | null {
  const at = ends.findIndex((end) => end !== null && end > (sentAt ?? Infinity));
  return at < 0 ? null : at;
}

/** The seq the turn after `last` takes (`from` when there is none): a message waiting there has that turn's already. */
function nextSeqAfter(last: TurnPlace | undefined, from: number): number {
  return last ? last.seq + (last.ahead ? 0 : 1) : from;
}

/** Where a page starts that would start at `at`: a turn and the messages waiting before it share a seq and are not parted. */
function placeStart(turns: readonly TranscriptTurn[], at: number): number {
  let start = Math.max(0, at);
  while (start > 0 && turns[start - 1]!.seq === turns[start]?.seq) start -= 1;
  return start;
}

/** Two runs of turns, each in the order of their places, as one. */
function byPlace(a: readonly TranscriptTurn[], b: readonly TranscriptTurn[]): TranscriptTurn[] {
  const out: TranscriptTurn[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) out.push(j >= b.length || (i < a.length && compareTurns(a[i]!, b[j]!) <= 0) ? a[i++]! : b[j++]!);
  return out;
}

/** A turn as a batch carries it whole: every item, as a reader that held it before replaces it (`TurnPatch`). */
function wholePatch(turn: TranscriptTurn): TurnPatch {
  const { items, ...meta } = turn;
  return { ...meta, itemIds: items.map((item) => item.id), items: [...items] };
}

/** The stored segment a turn is read in. */
function segmentOf(seq: number): number {
  return Math.floor(seq / TIMELINE_SEGMENT_TURNS);
}

function pendingRequestSettlement(request: PendingRequest): Settlement {
  return {
    itemId: request.itemId,
    kind: request.kind,
    title: request.title,
    ...(request.subject !== undefined ? { subject: request.subject } : {}),
    ...(request.detail !== undefined ? { detail: request.detail } : {}),
    ...(request.description ? { description: request.description } : {}),
    ...(request.tool !== undefined ? { tool: request.tool } : {}),
    ...(request.about ? { about: request.about } : {}),
    ...(request.purpose ? { purpose: request.purpose } : {}),
    ...(request.files ? { files: request.files } : {}),
    ...(request.readFiles ? { readFiles: request.readFiles } : {}),
    ...(request.options.length > 0 ? { options: request.options } : {}),
    ...(request.origin ? { origin: request.origin } : {}),
    ...(request.origin?.source === 'app-install' || request.origin?.source === 'agent-question'
      ? { host: { kind: request.origin.source, payload: request.origin.payload } }
      : {}),
    ...(request.questions ? { questions: request.questions, askedAt: request.askedAt } : {}),
    ...(request.skippable === true ? { skippable: true } : {}),
    ...(request.canDiscuss === true ? { canDiscuss: true } : {}),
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

/** How many turns one read back to a turn gathers before it answers with what it has (`getOlder`'s `until`). */
const READ_TO_TURNS = 1024;
/** Stored turns read at a time by a walk of every turn (`pages`), whole and as an outline. */
const PAGE_TURNS = 16;
const OUTLINE_PAGE_TURNS = 256;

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
