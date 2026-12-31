import { deliverySourceIds, inputEcho, isInputEcho, type InputEcho } from '@gugu/core/local/agent/deliveryIdentity';
import { emptyRecordSource, foldJournal, type FoldedTurn } from './journal-turns';
import { SessionRecordNotFoundError } from './sources/shared';
import { HostPrompts, type HostPromptReceipts, type PromptTurnReceipts } from './host-prompts';
import { applyHostTurnEnd, type HostTurnEnd } from './host-turn-end';
import { ownIds, ranFrom } from './runtime-turn';
import { journalSkeleton } from './journal-skeleton';
import { decodeJournalTurn, encodeJournalTurn, REF_META, type TranscriptPlace } from './journal-v2';
import { markHistoryReverted } from '../acp/models/turns/history-reverted';
import { turnNames, userMessages } from './turn-facts';
import { walkTurns } from './turn-view';
import { clientMessageIdOf, withoutRanInserts } from './inserts';
import { guguToolEvent } from '../acp/transport/gugu-tool-identity';
import type { NormalizedEvent } from '../acp/reducer/normalized-event';
import type { ParserState } from '../acp/reducer/reducer';
import type { AgentState } from '../acp/models/agents';
import { AcpTranscriptParser } from '../acp/reducer';
import { forEachImage, toolCallName, type ToolImage, type ToolImageRef } from '../acp/models/turns/tool-calls';
import type { TranscriptItem, TranscriptTurn, TranscriptTurnOutcome } from '../acp/models/turns/turn';
import { RECENT_ACTION_MAX_ENTRIES, recentActionName } from '../acp/recent-actions';
import { isReplyCut, upstreamSaid } from '../acp/upstream-said';
import { redactSecrets } from '@gugu/session-shared/logger';
import { questionAnswered, readQuestion } from './sources/question-tools';
import type {
  HeardInput,
  HearInput,
  JournalRevert,
  RecordBoundary,
  RecordEntry,
  RecordImageRef,
  RecordLine,
  RecordResetReason,
  SaidInput,
  SessionRecordResume,
  SessionRecordSource,
  Settlement,
  StoredTurn,
  TimelineSegment,
  TimelineTurnStore,
} from './contract';
import { TIMELINE_SEGMENT_TURNS } from './contract';
import type { JournalMissing, JournalRecord, StoredEcho } from './contract';

/**
 * @@@one-fold - a session's turns are folded once, here, from its two sources: the agent's record and gugu's journal
 * (`sources/gugu-journal.ts`). Each is read on from its own cursor; their turns are merged as they are read
 * (`foldJournal`: the journal says what ran here and how it was drawn, the record fills in what only it holds and the
 * turns gugu never saw), with what only the host knows of them (how a PTY engine ended, what the person sent). A merged
 * turn that has settled leaves memory for the turn store as it settles (@@@no-resident-turns), in segments of
 * `TIMELINE_SEGMENT_TURNS` numbered by place (`seq`); only the turns after them (`tail`) are held. Every reader (the
 * chat, the search index, a phone) reads the store and the tail, nothing else parses the sources.
 *
 * A checkpoint (`FoldCheckpoint`) carries both cursors and the tail: the next fold reads only what either file grew.
 * Either source starting over (a record replaced, a journal rewritten by a revert) starts the whole fold over, in a new
 * generation of the store.
 */

/**
 * @@@version-knobs - Which number to bump for a change, so a checkpoint saved before it is not read on as if after it.
 * A mismatch is not an error: what it guards is read again from the start of its file, the whole fold with it.
 *
 * | Changed | Bump | Read again |
 * |---------|------|------------|
 * | what a harness's parser makes of its record (events, ids, kept state) | that source's resume version: `CLAUDE_RESUME_VERSION` (`claude-jsonl.ts`), `resumeVersion` in `codex-jsonl.ts`, `copilot-events.ts`, `tree-jsonl.ts` | that harness's sessions, each on its next open (the source resets: `jsonl-tail-source.ts`) |
 * | how gugu's journal is read (`gugu-journal.ts`) | its `resumeVersion` | every session with a journal, on its next open |
 * | the fold, the reducer it runs, or what a checkpoint or stored segment holds | `FOLD_CHECKPOINT_VERSION` below | every session: on its next open (`fold.ts`), and indexed ones in the background (`checkpointOutdated`) |
 * | an optional field older data lacks, read with a default | neither | nothing |
 *
 * A `FOLD_CHECKPOINT_VERSION` bump re-reads every record whole, the largest being gigabytes: its line below says why,
 * and its PR says what the re-read costs and why a narrower bump or reading the old shape would not do.
 */
// 14: a stored count need not end a segment (the last one is written again as turns settle); `parked` turns.
// 16: a held journal turn keeps its pictures' places only (`journalImages`); before, they were inline in `journal`.
// 17: a journal's records are folded one after another (`FoldSegment`), each turn by its `src`; turns an out-of-order
// journal line stored twice before are folded once.
// 18: every stored journal turn's line key and seq (`storedLines`): a later line of it replaces it in place.
// Keep `version` the first key: `checkpointOutdated` reads only it.
export const FOLD_CHECKPOINT_VERSION = 18;

/** Why a fold has no checkpoint to write now (`TurnFold.checkpoint`). */
type CheckpointWithheld = { readonly withheld: string };

export type FoldCheckpoint = {
  readonly version: number;
  readonly resume: SessionRecordResume | null;
  readonly journalResume: SessionRecordResume | null;
  readonly epoch: string;
  readonly lastAt: number | null;
  readonly lastBoundaryMessageId: string | null;
  /** The last boundary was a failure its harness may go on from by itself (`RecordBoundary.retries`). */
  readonly lastBoundaryRetries?: boolean;
  /** The reducer's state: the record turns not yet in the store. */
  readonly parser: ParserState;
  /** The journal's turns not yet in the store, by key, in the order they were read. */
  readonly journal: readonly (readonly [string, TranscriptTurn])[];
  readonly stored: StoredTurns;
  /** What the journal turns that left last cover (`StoredCover`): a late record copy of one is not drawn again. */
  readonly cover: readonly StoredCover[];
  /** Stored journal line keys and positions. A named record awaiting its first line uses a record: key. */
  readonly storedLines: readonly (readonly [string, number])[];
  /** Stored turns whose call still runs (`Parked`), written again as their record goes on. */
  readonly parked: readonly Parked[];
  readonly seenKeys: readonly string[];
  readonly questions: readonly Settlement[];
  readonly recentActions: readonly RecentAction[];
  /** Pictures of the tail's tool calls, left in the record: item id → their places. */
  readonly images: readonly (readonly [string, readonly RecordImageRef[]])[];
  /** Pictures of the journal turns, left in the journal: item id → their places in it, whichever file it is now (`journalImages`). */
  readonly journalImages: readonly (readonly [string, readonly JournalImagePlace[]])[];
  /** The journal was folded without the record, which its agent had not written yet (`TurnFoldDeps.journalPrimary`). */
  readonly recordAbsent?: true;
  /** The record this fold reads, of several the journal names, and the turns of the ones before it (`FoldSegment`). */
  readonly segment?: FoldSegment;
  /** The records the journal named up to `journalResume` (`TurnFoldDeps.records`): a later turn's goes on from here. */
  readonly records?: readonly JournalRecord[];
};

/**
 * One of the records a session's journal names (its `source` line `src`): the fold reads it and its part of the journal
 * from `from` on (null: the first), after the earlier records' turns, already stored (`base`; null: none before it). Only a later record's
 * turn ends it (`nextRecord`); none of them is read again.
 */
export type FoldSegment = { readonly src: number; readonly from: number | null; readonly providerSessionId: string; readonly recordPath?: string; readonly base: StoredTurns | null };

/**
 * The merged turns in the store, whole segments of them; how many of the record's turns went with them; and when the
 * turns of each segment had last begun (the latest `ranFrom` in it, null: none has a time).
 */
export type StoredTurns = { readonly generation: string; readonly count: number; readonly records: number; readonly ends: readonly (number | null)[] };
type StoredCover = { readonly ids: readonly string[]; readonly from: number | null; readonly until: number | null };
export type RecentAction = { id: string; name: string; at: number };
/**
 * A stored turn whose call still runs (a background subagent): its record turns (`rows`, by id) stay in the reducer, which
 * the call's next lines update, and the turn is written again at its place (`seq`) as they change, until the call ends.
 * `journal`: the journal turn it was drawn with, whole; `written`: the record turns as last written (not checkpointed).
 * `reading`: its journal turn is still a skeleton, read back whole when its segment is built; it is not written again
 * before (not checkpointed: a checkpoint waits for the segment).
 */
type Parked = { readonly seq: number; readonly rows: readonly string[]; journal: TranscriptTurn | null; written?: readonly TranscriptTurn[]; reading?: true };
/** A picture's place in the journal: a `RecordImageRef` without its file, which is the journal as it is now (`journalPath`). */
export type JournalImagePlace = Omit<RecordImageRef, 'path'>;
/** A journal turn the fold holds: whole, or its skeleton (`journalSkeleton`) until it is read back from its line. */
/** `reverted`: the reverts that marked a turn held as its skeleton (`markHistoryReverted`), marked again when read back. */
type JournalTurn = { readonly key: string; turn: TranscriptTurn; readonly line?: RecordLine; whole: boolean; reverted?: Array<{ count: number; at: number }> };

/** First turn removed in runtime order. Only a complete journal can use time when its anchor is missing. */
export function journalRevertIndex(journal: readonly { turn: TranscriptTurn }[], { anchor, startedAt }: JournalRevert, hasStored = false): number {
  const from = journal.findIndex(({ turn }) => turn.items.some(item => item.kind === 'message' && item.role === 'user' && item.revertAnchor === anchor));
  if (from >= 0 || hasStored || startedAt === null) return from;
  return journal.findIndex(({ turn }) => (ranFrom(turn) ?? -Infinity) >= startedAt);
}

export type TurnFoldDeps = {
  sessionId: string;
  journal?: SessionRecordSource | null;
  /** Where settled turns go; without one every turn stays in the tail. */
  turnStore?: TimelineTurnStore;
  /**
   * The same session's record and journal as new sources, read from their start. A source cannot be started again once
   * stopped, and a source starting over once turns are stored means folding both again (`refold`): required with a store.
   */
  reopen?: () => { source: SessionRecordSource; journal: SessionRecordSource | null };
  hostTurnEnds?: () => readonly HostTurnEnd[];
  /**
   * The journal is the session's turns and the record only fills them in (an ACP session): a record its agent has not
   * written yet is folded without, and looked for again as the journal goes on (needs `reopen`).
   */
  journalPrimary?: boolean;
  hostPrompts?: HostPromptReceipts;
  promptTurns?: PromptTurnReceipts;
  answerableQuestions?: boolean;
  checkpoint?: FoldCheckpoint | null;
  /** The record of several this fold reads (`FoldSegment`); a checkpoint's own is read on instead. */
  segment?: FoldSegment;
  /** A journal turn of a later record than this fold's (`FoldSegment.src`; any, reading none) was read: its owner goes on with it (`nextRecord`). */
  onNextRecord?: (src: number) => Promise<void>;
  /** A record the journal names, read (its `source` line): the one a later turn's `src` goes on to (`onNextRecord`). */
  onRecordNamed?: (record: JournalRecord) => void;
  /** The records named so far, kept with the checkpoint (`FoldCheckpoint.records`). */
  records?: () => readonly JournalRecord[];
  readRecordImage?: (ref: RecordImageRef) => Promise<string | null>;
  onError?: (error: unknown) => void;
  now?: () => number;
  newGeneration?: () => string;
  /**
   * Told of each journal turn read from a line, as it is stored and as the tail holds it (`resolveTail`): which of the
   * references its turn would make (written as a recorded turn's line) the record does not hold. A conversion of the
   * journal (`journal-convert.ts` in the desktop host) keeps those whole.
   */
  journalResolved?: (line: RecordLine, missing: readonly string[]) => void;
};

/** What changed in a fold: its turns, the record's questions (by item id), or the whole of it (a new generation). */
export type FoldChange = {
  reset?: Extract<RecordResetReason, 'source_replaced' | 'source_unreadable'>;
  questions?: readonly string[];
  /** Turns written to the store since the last change, as written: a reader following the tail is told how they ended. */
  left?: readonly TranscriptTurn[];
  /** The person's messages read since the last change, in the tail or in what left it (@@@one-echo-judgement). */
  said?: readonly SaidInput[];
  /** The person's messages in the turns a revert took back since the last change. */
  unsaid?: readonly SaidInput[];
  /**
   * Journal turns whose references the record turned out not to hold (`FoldedTurn.missing`), each told once: what the
   * runtime drew of them is to be written again in their line (`journal-v2.ts`), which the fold holds them for.
   */
  missing?: readonly FoldMissing[];
};
/** A journal turn's line id (`journalLineId`) and the references of it the record does not hold. */
export type FoldMissing = JournalMissing;

/** Turns parked at most (`Parked`): past it the oldest is let go as last written, its call left as it then stood. */
const PARKED_TURNS = 16;
/** Turns read from the store at a time by a reader that walks all of them (`pages`): what it holds, however long a segment is. */
const PAGE_TURNS = 16;
/**
 * How many turns may follow a journal turn held for what is to be filled in (`FoldChange.missing`) before it leaves
 * without: it is then drawn saying what was not found (`missingLine`), and a fill that comes later is not drawn.
 */
const HELD_FOR_FILL_TURNS = 16;
/** Tries at a segment write (`writeSegment`), and at reading a journal turn back (`readBack`). */
const WRITE_TRIES = 3;
const READ_BACK_TRIES = 2;
/**
 * Settled turns held at most once the store failed (`storeFailed`): past it the oldest are let go unwritten (`lost`),
 * and readers are told that older turns are missing, not that the session starts there. Memory holds these and the
 * turns not settled yet (the turn in progress, a last turn the other source may still fill in).
 */
const FAILED_STORE_TURNS = 512;
/** While the record is first read, settled turns read from this much of it (characters) leave, whole segment or not. */
const SETTLED_READ_CHARS = 4 << 20;
/** How much of the sources (characters) may wait for the store in turns not written yet, before a read waits (`room`). */
const UNWRITTEN_CHARS = 64 << 20;
/**
 * Record entry keys remembered (`seenKeys`), the newest: a source sends an entry again only near where it reads (a row
 * updated at its watermark, a tail read again), never one far behind it.
 */
const SEEN_KEYS = 4096;
/** Journal turns that left the tail whose cover is kept (`StoredCover`): a record lags its journal by a few turns at most. */
const COVER_TURNS = 256;

let generations = 0;
const defaultGeneration = () => `${Date.now().toString(36)}-${(generations += 1)}-${Math.random().toString(36).slice(2, 8)}`;

export class TurnFold {
  private parser: AcpTranscriptParser;
  private seenKeys = new Set<string>();
  private lastAt: number | null = null;
  private lastBoundaryMessageId: string | null = null;
  private lastBoundaryRetries = false;
  /**
   * The journal's turns not in the store, by when each ran (`ranFrom`), the order they are merged in. While the fold
   * first reads, each is kept as its skeleton (`journalSkeleton`) and read back whole from its line when it is stored or
   * stays in the tail: a journal can hold gigabytes, and its turns are needed whole only as they are written.
   */
  private journal: JournalTurn[] = [];
  private journalKeys = new Map<string, JournalTurn>();
  private journalRevision = 0;
  /** The record is being read for the first time: a turn leaves only once the record has gone past it (`frontier`). */
  private reading = false;
  /** How much of the record (`onEntries` size) was read since turns last left memory (`settled`). */
  private readSince = 0;
  /** How much of both sources this fold has read in all (`onEntries` size: characters decoded). */
  private readTotal = 0;
  /** Both sources being folded again from their start (`refold`); `again`: one started over meanwhile. */
  private restarting: Promise<void> | null = null;
  private again = false;
  /** A source started over in place: the next change says so (`changed`), or a tick later if none comes. */
  private resetPending: FoldChange['reset'] | null = null;
  private record: SessionRecordSource;
  private journalSource: SessionRecordSource | null;
  private stored: StoredTurns;
  private ownSegment: FoldSegment | null;
  /** Closed (`close`): every turn settles. */
  private closed = false;
  /** Going on to the next record (`nextRecord`): read to where it is written once this is done. */
  private switching: Promise<void> | null = null;
  private cover: StoredCover[] = [];
  private parked: Parked[] = [];
  /**
   * Turns written since the last change was said (`FoldChange.left`), by id, each as last written (a parked turn may be
   * written again); none are gathered while the fold first reads.
   */
  private left = new Map<string, StoredTurn>();
  /** What the last change left as told of the person's messages (`FoldChange.said`), and each message's echo, as drawn and as the record has it. */
  private saidTold = new Set<string>();
  /** Those a revert took back since the last change (`FoldChange.unsaid`). */
  private unsaid: SaidInput[] = [];
  private readonly shownEcho = new WeakMap<TranscriptItem, InputEcho>();
  private readonly nativeEcho = new WeakMap<TranscriptItem, InputEcho>();
  /** @@@stored-line-replace - each stored journal turn's line key → its seq (`FoldCheckpoint.storedLines`). */
  private storedLines = new Map<string, number>();
  /** Stored turns being replaced by a later line of theirs (`replaceStored`), in the order their lines were read. */
  private replacing: Promise<void> = Promise.resolve();
  private questionMap = new Map<string, Settlement>();
  private questionsAwaitingInput = new Map<string, string>();
  private changedQuestions = new Set<string>();
  private recent = new Map<string, RecentAction>();
  /**
   * The actions already timed of what is walked again, so that one pruned from `recent` does not come back with a later
   * time: the turn in progress's (`seenTurn`), and the subagents' steps, which the parser holds anyway.
   */
  private seenTurn: string | null = null;
  private recentSeen = new Set<string>();
  private agentSeen = new Set<string>();
  private imageOrigins = new Map<string, RecordImageRef>();
  private archivedImages = new Map<string, readonly RecordImageRef[]>();
  /**
   * @@@journal-picture-places - the journal turns' pictures left in the journal (`picturesLeft`), by item id: the
   * journal's own state, kept when the record alone is read again and dropped with the journal's turns. A place holds
   * no file: it is read from the journal as it is now (`journalPath`), which may have moved since it was checkpointed.
   */
  private journalImages = new Map<string, readonly JournalImagePlace[]>();
  /** The journal file as it is now: where its entries were last read from, or where it resumed. */
  private journalPath: string | null = null;
  private readonly sent: HostPrompts;
  private hostEnds: readonly HostTurnEnd[] = [];
  private hostEnded = new WeakMap<TranscriptTurn, TranscriptTurn>();
  private merged: { history: readonly TranscriptTurn[]; active: TranscriptTurn | null; journal: number; sent: number; hostEnds: unknown;
    lines: JournalTurn[]; value: FoldedTurn[]; tail: TranscriptTurn[] } | null = null;
  private readonly withSeq = placing();
  /** Segments with an append not on disk yet: a read of one waits for it. */
  private writing = new Map<number, Promise<void>>();
  private writes: Promise<void> = Promise.resolve();
  /** How much of both sources was read into turns held whole since turns last left memory: `unwritten` once they leave. */
  private heldSince = 0;
  /** How much was read of the turns that left and are not written yet (`room`). */
  private unwritten = 0;
  /** A generation a journal turn went into as its skeleton, not read back (`readBack`): no checkpoint names it. */
  private unread: string | null = null;
  /** The store failed a write for good (`writeSegment`): what went to it is let go, and few turns are held (`letGoUnwritten`). */
  private storeFailed = false;
  /** Turns let go unwritten once the store failed (`FAILED_STORE_TURNS`): every turn before this `seq` is gone. */
  private lost = 0;
  /** Folded without the record its agent has not written yet (`journalPrimary`); `looking`: looking for it again. */
  private recordAbsent = false;
  private looking: Promise<void> | null = null;
  /** Where the record is read (`TranscriptPlace`): a v2 journal turn's reference not found there is said so. */
  private readAt: TranscriptPlace = { path: null, read: false };
  /** Journal turns told as missing references (`FoldChange.missing`), by line key. */
  private told = new Set<string>();
  /** Why the checkpoint begun from could not be gone on from, when its store had lost its turns. */
  notResumed: unknown = null;
  private listeners = new Set<(change: FoldChange) => void>();
  private suspended = false;
  private pending: FoldChange | null = null;
  private disposed = false;
  private readonly now: () => number;
  private readonly newGeneration: () => string;
  private epochValue: string;

  constructor(source: SessionRecordSource, private readonly deps: TurnFoldDeps) {
    if (deps.turnStore && !deps.reopen) throw new Error('turn fold: a store needs `reopen`, to fold again once a source starts over');
    this.record = source;
    this.journalSource = deps.journal ?? null;
    this.now = deps.now ?? (() => Date.now());
    this.newGeneration = deps.newGeneration ?? defaultGeneration;
    this.parser = new AcpTranscriptParser({ sessionId: deps.sessionId });
    this.sent = new HostPrompts(deps.hostPrompts, deps.promptTurns);
    this.hostEnds = deps.hostTurnEnds?.() ?? [];
    this.ownSegment = deps.segment ?? null;
    this.stored = this.firstStored();
    this.epochValue = this.stored.generation;
  }

  /** The turns this fold's own record put in the store, after the earlier records' (`FoldSegment.base`). */
  private get storedOwn(): number { return this.stored.count - (this.ownSegment?.base?.count ?? 0); }

  /** The record of several this fold reads (`FoldSegment.src`), or none. */
  get segmentSrc(): number | null { return this.ownSegment?.src ?? null; }

  /** A store to start over in: after the earlier records' turns, in their generation; or a new generation. */
  private firstStored(): StoredTurns {
    return this.ownSegment?.base ? { ...this.ownSegment.base, records: 0 } : { generation: this.newGeneration(), count: 0, records: 0, ends: [] };
  }

  /** A record nothing more comes for (`fold.ts`): every turn it holds settles, none waiting for a line or a source. */
  async close(): Promise<StoredTurns> {
    this.closed = true;
    // Its turn still running ends with it: no later line of this record ends it (the journal's own end is drawn over this one).
    if (this.parser.activeTurn) this.parser.settleTurn({ kind: 'cancelled', reason: 'cancelled' }, this.lastAt ?? this.now());
    this.merged = null;
    this.drain();
    await this.whenWritten();
    return this.stored;
  }

  /**
   * The session's next record (`FoldSegment`): this one's turns settle and stay stored, the journal turns from `next.from`
   * on are its (read again with its part of the journal), and the fold goes on with it. The earlier record is not read again.
   */
  async nextRecord(next: Omit<FoldSegment, 'base'>, sources: { source: SessionRecordSource; journal: SessionRecordSource | null }): Promise<void> {
    this.journal = this.journal.filter(({ turn }) => (ranFrom(turn) ?? -Infinity) < (next.from ?? -Infinity));
    this.journalRevision += 1;
    const base = await this.close();
    this.closed = false;
    this.ownSegment = { ...next, base };
    this.record.stop();
    this.journalSource?.stop();
    this.record = sources.source;
    this.journalSource = sources.journal;
    this.clearRecord();
    this.clearJournal();
    this.stored = this.firstStored();
    await this.read(undefined);
    this.changed({});
  }

  /** Its owner goes on to the record of `src` (`onNextRecord`); a catch-up waits until it has, every record it goes through. */
  private goingOn(src: number): void {
    const going = this.deps.onNextRecord?.(src);
    if (!going || this.switching === going) return;
    this.switching = going;
    void going.finally(() => { if (this.switching === going) this.switching = null; });
  }

  /** Reads both sources as written by now, from the checkpoint when it still holds. */
  async begin(): Promise<void> {
    const checkpoint = this.deps.checkpoint;
    const restored = !!checkpoint && await this.restore(checkpoint);
    await this.read(restored ? checkpoint : undefined);
    // A source started over while it was first read: the fold is read again whole. A later record it read a turn of: gone on to.
    while (this.restarting || this.switching) await (this.restarting ?? this.switching);
  }

  /**
   * Reads the journal (as skeletons), then the record, each from the checkpoint's cursor when it holds. What a source
   * sends once it is no longer this fold's (`refold` replaced it) is not read.
   */
  private async read(checkpoint: FoldCheckpoint | undefined): Promise<void> {
    let record = this.record;
    this.suspended = true;
    try {
      await this.startJournal(checkpoint?.journalResume);
      if (record !== this.record || this.disposed) return;
      this.reading = true;
      try {
        await this.learnPlace(record);
        await this.startRecord(record, checkpoint?.recordAbsent ? undefined : checkpoint?.resume ?? undefined);
      } catch (error) {
        if (!this.foldsWithout(error)) throw error;
        record.stop();
        record = this.record = emptyRecordSource(record.locator);
        this.recordAbsent = true;
        // Where it was looked for: what a reference not found says (`missingLine`).
        this.readAt = { path: (error as SessionRecordNotFoundError).searched.join(', ') || null, read: false };
        await this.startRecord(record);
      }
    } finally {
      if (record === this.record) {
        this.reading = false;
        this.suspended = false;
        // Merged while the record was read, only up to where it had read: every journal turn is merged from here on.
        this.merged = null;
      }
    }
    if (record !== this.record) return;
    this.drain();
    await this.wholeTail();
    this.pending = null;
    this.resetPending = null;
  }

  /** The journal first: the record's turns are merged as they are read, and leave as they settle. */
  private async startJournal(resume?: SessionRecordResume | null): Promise<void> {
    const journal = this.journalSource;
    await journal?.start({
      onEntries: (entries, size = 0) => {
        if (journal !== this.journalSource) return;
        this.readTotal += size;
        // First read, a journal turn is held as its skeleton (`keepJournal`).
        if (!this.suspended) this.heldSince += size;
        this.applyJournal(entries);
      },
      room: () => this.room(),
      onReset: () => { if (journal === this.journalSource) this.reset('journal', 'source_replaced'); },
      onError: (error) => this.deps.onError?.(error),
    }, resume ?? undefined);
    // Resumed, its turns held from the checkpoint read their pictures from the journal where it is now.
    if (journal?.recordPath && journal === this.journalSource) this.journalPath = await journal.recordPath();
  }

  /** Where `record` is read: its file as it is now, or none (`recordPath` absent: a record that is not a file). */
  private async learnPlace(record: SessionRecordSource): Promise<void> {
    const path = record.recordPath ? await record.recordPath().catch(() => null) : null;
    this.readAt = { path, read: !record.recordPath || path !== null };
    this.merged = null;
  }

  /**
   * @@@read-waits-for-store - a source reads on only once most of what left the fold is on disk. A turn is held until
   * its segment is written, and a record is read several times faster than its segments are: unpaced, the first read of
   * a record held most of it in memory (12-23: 2.8 GB of a 2.8 GB Claude record).
   */
  private room(): Promise<void> | undefined {
    return this.unwritten < UNWRITTEN_CHARS || this.disposed ? undefined : this.writes;
  }

  private startRecord(record: SessionRecordSource, resume?: SessionRecordResume): Promise<void> {
    return record.start({
      onEntries: (entries, size) => { if (record === this.record) this.apply(entries, size); },
      room: () => this.room(),
      onReset: (reason) => {
        if (record !== this.record || this.disposed) return;
        if (!resume && this.suspended && this.reading) return this.rewind();
        this.reset('record', reason);
      },
      onError: (error) => this.deps.onError?.(error),
    }, resume);
  }

  /**
   * @@@reset-in-first-read - Keep the record reader that just discovered a fork. Replacing it would discover
   * the same fork forever. If turns already left for the discarded generation, the journal must supply them
   * again from disk before this reader continues. Otherwise its current tail still contains every line.
   */
  private async rewind(): Promise<void> {
    const drained = this.storedOwn > 0;
    this.newRead(drained);
    if (!drained || !this.journalSource) return;
    this.journalSource.stop();
    const fresh = this.deps.reopen!();
    fresh.source.stop();
    this.journalSource = fresh.journal;
    this.reading = false;
    try { await this.startJournal(); }
    finally { this.reading = true; }
  }

  /** A record not written yet, of a session whose turns are its journal's: folded without it for now. */
  private foldsWithout(error: unknown): boolean {
    return !!this.deps.journalPrimary && !!this.journalSource && !!this.deps.reopen && error instanceof SessionRecordNotFoundError;
  }

  /**
   * Looks again for the record folded without (`recordAbsent`). Found, it is folded in: read beside the journal's turns
   * while none is stored, or both folded again once some are (a stored turn is not read back to fill it in).
   */
  private lookForRecord(): Promise<void> {
    if (!this.recordAbsent || this.restarting || this.disposed) return Promise.resolve();
    return this.looking ??= (async () => {
      const fresh = this.deps.reopen!();
      fresh.journal?.stop();
      const found = await fresh.source.recordPath?.().catch(() => null);
      if (!found || !this.recordAbsent || this.restarting || this.disposed) { fresh.source.stop(); return; }
      this.recordAbsent = false;
      if (this.storedOwn > 0) {
        fresh.source.stop();
        this.restarting = this.refold('source_replaced');
        return;
      }
      this.record.stop();
      const record = this.record = fresh.source;
      this.clearRecord();
      this.stored = this.firstStored();
      this.lost = 0;
      this.epochValue = this.ownSegment?.base ? this.newGeneration() : this.stored.generation;
      this.merged = null;
      this.reading = true;
      try {
        await this.learnPlace(record);
        await this.startRecord(record);
      } catch (error) {
        if (record !== this.record) return;
        if (!this.foldsWithout(error)) throw error;
        // Named, not written yet: looked for again later.
        record.stop();
        this.record = emptyRecordSource(record.locator);
        this.recordAbsent = true;
      } finally {
        if (record === this.record || this.recordAbsent) {
          this.reading = false;
          this.merged = null;
        }
      }
      if (this.disposed) return;
      this.drain();
      this.changed({ reset: 'source_replaced' });
    })().catch((error: unknown) => this.deps.onError?.(error)).finally(() => { this.looking = null; });
  }

  /** The generation of the store this fold writes: a new one each time it starts over. */
  get generation(): string { return this.stored.generation; }

  /** Starts with the generation; a reader holding an older one reads again from the start. */
  get epoch(): string { return this.epochValue; }

  /** How many merged turns are in the store: the tail's first turn has this `seq`. */
  get storedCount(): number { return this.stored.count; }

  /** The turns before this `seq` were let go unwritten (`FAILED_STORE_TURNS`): none of them can be read. */
  get lostCount(): number { return this.lost; }

  /** When the turns of each stored segment had last begun (`StoredTurns.ends`). */
  segmentEnds(): readonly (number | null)[] { return this.stored.ends; }

  /** The record is not written yet: the fold reads it once `catchUp` finds it. */
  awaiting(): boolean { return this.record.awaiting?.() === true; }


  /** The merged turns not in the store, oldest first, each with its place. */
  tail(): readonly TranscriptTurn[] { return this.fold().tail; }

  /** The journal turns held for what the record does not hold of them (`FoldChange.missing`), as they are now. */
  missingRefs(): FoldMissing[] {
    if (this.recordAbsent) return [];
    const { value, lines } = this.fold();
    return value.flatMap(({ line, missing }) => line === null || !missing ? [] : [{ line: lines[line]!.key.replace(/^gugu:/, ''), refs: missing }]);
  }

  /**
   * The journal lines of the tail drawn without some of what they refer to, by key: the record has not caught up with
   * them yet (`FoldedTurn.waiting`), or it went past them without it (`missing`, until the host fills them). With or
   * without the record: a line the fold reads before its agent wrote the record is drawn without it too.
   */
  partialLines(): string[] {
    const { value, lines } = this.fold();
    return value.flatMap(({ line, missing, waiting }) => line !== null && (missing || waiting) ? [lines[line]!.key] : []);
  }

  /** The record's subagents, the running ones with their calls (`subagent_update`). */
  get agents(): readonly AgentState[] { return this.parser.agents; }

  /** The questions the record holds (`readQuestion`), as the record answered them; a host's claims are not here. */
  questions(): ReadonlyMap<string, Settlement> { return this.questionMap; }

  recentActions(): readonly RecentAction[] { return [...this.recent.values()]; }

  subscribe(listener: (change: FoldChange) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** The stored turns at places `from`…`to` (`to` not among them), oldest first: those alone are read. */
  async turns(from: number, to: number): Promise<TranscriptTurn[]> {
    return (await this.storedTurns(from, to)).map(({ turn }) => turn);
  }

  /** The same turns as `outlineTurn` keeps them. */
  outline(from: number, to: number): Promise<TranscriptTurn[]> {
    return this.fromStore(from, to, (store, ...range) => store.outline(...range));
  }

  private storedTurns(from: number, to: number): Promise<StoredTurn[]> {
    return this.fromStore(from, to, (store, ...range) => store.read(...range));
  }

  /** A read of the store between two places, as far as it holds turns that can be read, once what is being written there is. */
  private async fromStore<T>(from: number, to: number, read: (store: TimelineTurnStore, generation: string, from: number, to: number) => Promise<T[]>): Promise<T[]> {
    const { generation, count } = this.stored;
    const until = Math.min(to, count);
    for (let index = Math.floor(from / TIMELINE_SEGMENT_TURNS); index * TIMELINE_SEGMENT_TURNS < until; index += 1) await this.writing.get(index);
    const first = Math.max(from, this.lost);
    if (first >= until) return [];
    try {
      return await read(this.deps.turnStore!, generation, first, until);
    } catch (error) {
      // The store failed while it was read (`failStore`): what it held is let go, and a read of it ends empty.
      if (this.storeFailed && first < this.lost) return [];
      throw error;
    }
  }

  /** When the turns of a stored segment began, by place. */
  async began(index: number): Promise<{ seq: number; from: number | null }[]> {
    const { generation, count } = this.stored;
    await this.writing.get(index);
    if (this.storeFailed) return [];
    return (await this.deps.turnStore!.began(generation, index)).filter(({ seq }) => seq < count);
  }

  /** The newest stored turn before `below` that goes by `name` (`turnNames`). */
  async find(name: string, below = Infinity): Promise<TranscriptTurn | undefined> {
    const { generation, count } = this.stored;
    await this.whenWritten();
    for (let before = Math.min(below, count); before > this.lost && !this.storeFailed;) {
      const seq = await this.deps.turnStore!.find(generation, name, before);
      if (seq === null || seq < this.lost) return undefined;
      const [turn] = await this.turns(seq, seq + 1);
      if (turn && turnNames(turn).includes(name)) return turn;
      // Written again since, without that name.
      before = seq;
    }
    return undefined;
  }

  async place(name: string, below?: number): Promise<number | undefined> { return (await this.find(name, below))?.seq; }

  /** Every turn once, oldest first, as they stood when asked (@@@one-view), however far the fold reads on meanwhile. */
  pages(): AsyncIterable<TranscriptTurn[]> {
    const { generation, count } = this.stored;
    return walkTurns({ first: this.lost, stored: count, tail: this.tail() }, PAGE_TURNS, async (from, to) => {
      const turns = await this.turns(from, to);
      if (this.stored.generation !== generation) throw new Error('The session record was replaced while its turns were read');
      return turns;
    });
  }

  /**
   * @@@one-echo-judgement - which of `inputs` the session's history holds, once both sources are read to now. The one
   * place that is judged: the host writes the answer in the input's row (`SessionLife.heard`), and nothing that reads the
   * session asks again. An input is held for good by the agent's own record (`nativeReceiptId`), or only drawn by the
   * host's journal, which says it was sent and not that the agent has it. A turn stored tells what it holds beside it
   * (@@@turn-facts), so an input costs a lookup, not a read of the turns since it was sent.
   */
  async hear(inputs: readonly HearInput[]): Promise<HeardInput[]> {
    if (inputs.length === 0) return [];
    // Before the record is read on: an input goes from the harness's inbox to its record, and is in neither only if read the other way round.
    const waiting = this.record.waitingInputs?.() ?? [];
    await this.catchUp();
    await this.whenWritten();
    const said = this.saidNow();
    const out: HeardInput[] = [];
    for (const input of inputs) {
      const sources = deliverySourceIds(input.text);
      const inbox = waiting.find((echo) => isInputEcho(input, echo));
      const here = said.filter((echo) => isInputEcho(input, echo));
      const native = here.find((one) => one.native);
      if (inbox) out.push({ id: input.id, turn: null, nativeReceiptId: inbox.id });
      else if (native) out.push({ id: input.id, turn: native.turn, nativeReceiptId: native.id });
      else {
        const stored = await this.storedEchoes({ id: input.id, sources }, input.sentAt);
        const recorded = stored.find((one) => one.native);
        const shown = here.at(-1) ?? stored.at(-1);
        if (recorded) out.push({ id: input.id, turn: recorded.turn, nativeReceiptId: recorded.id });
        else if (shown) out.push({ id: input.id, turn: shown.turn, nativeReceiptId: null });
      }
    }
    return out;
  }

  /** Where stored turns hold an input sent at `sentAt`: in the segment that ran then, the one before it, or a later one. */
  private async storedEchoes(input: { id: string; sources: readonly string[] }, sentAt = -Infinity): Promise<StoredEcho[]> {
    const { generation, count, ends } = this.stored;
    if (count === 0 || this.storeFailed) return [];
    const ran = ends.findIndex((end) => end !== null && end >= sentAt);
    const from = Math.max(0, (ran < 0 ? ends.length : ran) - 1) * TIMELINE_SEGMENT_TURNS;
    return this.deps.turnStore!.echoes(generation, input, Math.max(from, this.lost), count);
  }

  /** The person's messages in what this fold holds: every record turn's, drawn or not, and those the tail shows. */
  private saidNow(): SaidInput[] {
    const active = this.parser.activeTurn;
    const recorded = [...this.parser.history, ...(active ? [active] : [])].flatMap((turn) => this.nativeEchoes([turn]).map((echo) => ({ ...echo, turn: turn.id, native: true })));
    return [...recorded, ...this.tail().flatMap(shownEchoes(this.shownEcho))];
  }

  /**
   * The person's messages in record turns, by what an input is recognised by: the id the agent gave each, the input's own
   * where the host learned it, and the sources its envelope names, as the record has it and as the host sent it (a
   * harness may flatten what it was sent).
   */
  private nativeEchoes(records: readonly TranscriptTurn[]): InputEcho[] {
    return records.flatMap((record) => {
      const sent = userMessages(this.recordTurns([record])[0]!);
      return userMessages(record).map((item, index) => {
        const known = sent[index]!;
        const kept = this.nativeEcho.get(known);
        if (kept) return kept;
        const nativeId = known._meta?.guguNativeMessageId;
        const echo = inputEcho({ id: typeof nativeId === 'string' ? nativeId : item.id, text: item.text, clientMessageId: clientMessageIdOf(known) });
        const sources = [...new Set([...echo.sources ?? [], ...(known.text === item.text ? [] : deliverySourceIds(known.text))])];
        const whole: InputEcho = sources.length ? { ...echo, sources } : echo;
        this.nativeEcho.set(known, whole);
        return whole;
      });
    });
  }

  /** The person's messages not told yet (`FoldChange.said`), in the tail and in the turns that left since. */
  private saidToTell(left: readonly StoredTurn[]): SaidInput[] {
    const now = [...left.flatMap(({ turn, native }) => [...(native ?? []).map((echo) => ({ ...echo, turn: turn.id, native: true })), ...shownEchoes(this.shownEcho)(turn)]), ...this.saidNow()];
    const keys = now.map(({ id, turn, native, clientMessageId }) => `${native ? 'n' : 'j'}\n${turn}\n${id}\n${clientMessageId ?? ''}`);
    const fresh = now.filter((_, index) => !this.saidTold.has(keys[index]!) && keys.indexOf(keys[index]!) === index);
    this.saidTold = new Set(keys);
    return fresh;
  }

  /** A tool call's picture: from the tail's turns or a stored one, read from the record where it was left. */
  async readToolImage(itemId: string, index: number): Promise<ToolImage | null> {
    if (typeof itemId !== 'string' || !Number.isSafeInteger(index) || index < 0) return null;
    for (const turn of this.tail()) {
      const item = findItem(turn.items, itemId);
      if (item && 'toolCallId' in item) return this.pictureOf(item, index, this.placesOf(itemId)?.[index]);
    }
    const turn = await this.find(itemId);
    const item = turn && findItem(turn.items, itemId);
    if (!item || !('toolCallId' in item)) return null;
    return this.pictureOf(item, index, (await this.storedPictures(turn.seq, itemId))?.[index]);
  }

  /** Where the pictures of an item of the stored turn at `seq` were left in the record. */
  async storedPictures(seq: number, itemId: string): Promise<readonly RecordImageRef[] | undefined> {
    return this.deps.turnStore?.pictures(this.stored.generation, seq, itemId);
  }

  /**
   * The record's copy of a runtime turn's tool call, by its call id, newest turn first: a runtime turn's item ids are not
   * the record's, and it carries its pictures as refs only (`trimItemsForTransport`).
   */
  recordedCall(item: TranscriptItem): TranscriptItem | undefined {
    const callId = 'toolCallId' in item ? item.toolCallId : undefined;
    if (typeof callId !== 'string') return undefined;
    const tail = this.tail();
    for (let index = tail.length - 1; index >= 0; index -= 1) {
      const copy = findItem(tail[index]!.items, (one) => one !== item && 'toolCallId' in one && one.toolCallId === callId);
      if (copy) return copy;
    }
    return undefined;
  }

  /** Whether the record holds the pictures of `copy` (`recordedCall`): inline, or left in the record where it is known. */
  holdsPictures(copy: TranscriptItem): boolean {
    if ('images' in copy && copy.images?.length) return true;
    return 'imageRefs' in copy && !!copy.imageRefs?.length && this.placesOf(copy.id) !== undefined;
  }

  async readRecordedPicture(item: TranscriptItem, index: number): Promise<ToolImage | null> {
    const copy = this.recordedCall(item);
    return copy ? this.pictureOf(copy, index, this.placesOf(copy.id)?.[index]) : null;
  }

  /** The host's PTY engine ends changed (`HostTurnEnds`): the tail's turns end by them from now. */
  hostEndsChanged(): void {
    this.hostEnds = this.deps.hostTurnEnds?.() ?? [];
    this.hostEnded = new WeakMap();
    this.merged = null;
    this.changed({});
  }

  /** The journal holds the line `key`, not stored yet: a turn its runtime let go of is drawn from it now. */
  journaled(key: string): boolean { return this.journalKeys.has(key); }

  /** The journal's lines not stored yet, by key (`journaled`). */
  journalLines(): readonly string[] { return [...this.journalKeys.keys()]; }

  /** The runtime's turn: the record's copies of its prompts are named by it from now (`HostPrompts.learn`). */
  learn(turn: TranscriptTurn): void {
    const revision = this.sent.revision;
    this.sent.learn(turn);
    if (this.sent.revision === revision) return;
    this.merged = null;
    this.changed({});
  }

  /** A pty session's record is another now (`@@@follow-record`, `fold-worker.ts`): folded again from it. */
  recordRenamed(): void {
    if (this.disposed) return;
    this.recordAbsent = false;
    if (this.restarting) { this.again = true; return; }
    this.restarting = this.refold('source_replaced');
  }

  /** Reads both sources on to where they are written now. */
  async catchUp(): Promise<void> {
    while (this.switching) await this.switching;
    while (this.restarting) await this.restarting;
    await this.lookForRecord();
    while (this.restarting) await this.restarting;
    await this.record.catchUp?.();
    await this.journalSource?.catchUp?.();
    // A later record this read named a turn of: caught up once gone on to it.
    while (this.switching) await this.switching;
    await this.replaced();
  }

  /** Where the record was looked for when this fold went on without it (`recordAbsent`); null: it has its record. */
  get recordAbsentFrom(): string | null {
    return this.recordAbsent ? this.readAt.path ?? '' : null;
  }

  /** Characters of the record and journal this fold has read (`onEntries` size), from wherever it started. */
  get readChars(): number {
    return this.readTotal;
  }

  /** The checkpoint of this fold as it stands; null when there is none now (`checkpointOrWithheld` says why). */
  async checkpoint(): Promise<FoldCheckpoint | null> {
    const taken = await this.checkpointOrWithheld();
    return 'withheld' in taken ? null : taken;
  }

  /**
   * The checkpoint of this fold as it stands, or why there is none now (`withheld`): a fold that writes none is read
   * from the start the next time, so its reason is said, never dropped.
   */
  async checkpointOrWithheld(): Promise<FoldCheckpoint | CheckpointWithheld> {
    if (this.disposed) return { withheld: 'the fold was disposed' };
    if (this.restarting) return { withheld: 'a source started over and is being read again' };
    const reading = this.record.resumePoint?.();
    const journalReading = this.journalSource?.resumePoint?.();
    // The checkpoint names the stored segments: each must be on disk first, with the turns replaced since in them.
    await this.replaced();
    await this.writes;
    const [resume, journalResume] = await Promise.all([reading, journalReading]);
    if (this.restarting) return { withheld: 'a source started over and is being read again' };
    if (resume === undefined && this.record.resumePoint) return { withheld: 'the record gave no place to read on from' };
    if (resume === null) return { withheld: 'the record has no place to read on from (not opened, gone, or replaced on disk)' };
    if (journalResume === null) return { withheld: 'the journal has no place to read on from (not opened, gone, or replaced on disk)' };
    if (this.writing.size > 0) return { withheld: `${this.writing.size} stored segments are still being written` };
    // A turn not read back whole stands as its skeleton: the last good checkpoint stays, to be read on from again.
    if (this.storeFailed) return { withheld: 'a stored segment failed to write' };
    if (this.unread === this.stored.generation) return { withheld: 'a stored segment could not be read back' };
    const skeletons = this.journal.filter((one) => !one.whole).length;
    if (skeletons > 0) return { withheld: `${skeletons} of ${this.journal.length} journal turns are not read back whole` };
    const { parser, images } = this.parserForCheckpoint();
    return {
      version: FOLD_CHECKPOINT_VERSION,
      resume: resume ?? null,
      journalResume: journalResume ?? null,
      epoch: this.epochValue,
      lastAt: this.lastAt,
      lastBoundaryMessageId: this.lastBoundaryMessageId,
      lastBoundaryRetries: this.lastBoundaryRetries,
      parser,
      journal: this.journal.map(({ key, turn }) => [key, turn] as const),
      stored: this.stored,
      cover: this.cover,
      storedLines: [...this.storedLines],
      parked: this.parked.map(({ seq, rows, journal }) => ({ seq, rows, journal })),
      seenKeys: [...this.seenKeys],
      questions: [...this.questionMap.values()],
      recentActions: [...this.recent.values()],
      images,
      journalImages: [...this.journalImages],
      ...(this.recordAbsent ? { recordAbsent: true as const } : {}),
      ...(this.ownSegment ? { segment: this.ownSegment } : {}),
      ...(this.deps.records ? { records: this.deps.records() } : {}),
    };
  }

  /** Stops reading; settles once what was already being written to the store is written (`whenWritten`). */
  dispose(): Promise<void> {
    this.disposed = true;
    this.listeners.clear();
    this.record.stop();
    this.journalSource?.stop();
    return this.whenWritten();
  }

  /**
   * @@@written-after-dispose - Settles once the stored-turn write chain is quiet. After `dispose`, a queued segment
   * cannot enter the write loop. A segment already in that loop can still finish or retry: wait for it before
   * removing the store, or it can recreate the directory.
   */
  async whenWritten(): Promise<void> {
    for (let seen: Promise<void> | null = null; seen !== this.writes;) {
      seen = this.writes;
      await seen;
    }
  }

  // ─── reading ─────────────────────────────────────────────────────────────

  private async restore(checkpoint: FoldCheckpoint): Promise<boolean> {
    if (checkpoint.version !== FOLD_CHECKPOINT_VERSION) return false;
    // Its turns are in a store this fold cannot read: fold from the start.
    if (checkpoint.stored.count > 0 && !this.deps.turnStore) return false;
    // A record that cannot be read on, or a journal without its cursor, is read from the start, and so is all of it.
    if (checkpoint.recordAbsent) {
      // Folded without the record: one written since is read from its start, beside the journal's turns, while none is
      // stored; with turns stored, both are folded again.
      if (!this.deps.journalPrimary) return false;
      if (checkpoint.stored.count > (checkpoint.segment?.base?.count ?? 0) && await this.record.recordPath?.().catch(() => null)) return false;
    } else if (!checkpoint.resume && this.record.resumePoint) return false;
    if (!!this.journalSource !== !!checkpoint.journalResume) return false;
    // Its store must still hold its turns (a generation is removed whole).
    const { generation, count } = checkpoint.stored;
    if (count > 0 && !await this.deps.turnStore!.has(generation, Math.ceil(count / TIMELINE_SEGMENT_TURNS) - 1)) {
      this.notResumed = new Error(`the stored turns of ${generation} are gone`);
      return false;
    }
    this.load(checkpoint);
    return true;
  }

  /** The turns a checkpoint holds that its store does not, merged as its fold drew them: read with neither source opened. */
  static checkpointTail(checkpoint: FoldCheckpoint, deps: Pick<TurnFoldDeps, 'sessionId' | 'hostTurnEnds'>): readonly TranscriptTurn[] {
    if (checkpoint.version !== FOLD_CHECKPOINT_VERSION) throw new Error(`turn fold: a checkpoint of version ${checkpoint.version} is not this version's`);
    const fold = new TurnFold({ locator: { harness: 'gugu', providerSessionId: deps.sessionId, roots: [] }, start: async () => {}, stop: () => {} }, deps);
    fold.load(checkpoint);
    return fold.tail();
  }

  private load(checkpoint: FoldCheckpoint): void {
    this.ownSegment = checkpoint.segment ?? null;
    this.stored = checkpoint.stored;
    this.epochValue = checkpoint.epoch;
    this.parser.restoreState(checkpoint.parser);
    this.parser.setTurnIndexBase(checkpoint.stored.records);
    this.lastAt = checkpoint.lastAt;
    this.lastBoundaryMessageId = checkpoint.lastBoundaryMessageId;
    this.lastBoundaryRetries = checkpoint.lastBoundaryRetries ?? false;
    for (const [key, turn] of checkpoint.journal) this.keepJournal(key, turn, undefined);
    this.cover = [...checkpoint.cover];
    this.storedLines = new Map(checkpoint.storedLines);
    this.parked = checkpoint.parked.map((one) => ({ ...one }));
    this.seenKeys = new Set(checkpoint.seenKeys);
    this.questionMap = new Map(checkpoint.questions.map((one) => [one.itemId, one]));
    this.recent = new Map(checkpoint.recentActions.map((one) => [one.id, one]));
    this.seenTurn = checkpoint.parser.transcript.active?.id ?? null;
    this.recentSeen = new Set();
    forEachAction(checkpoint.parser.transcript.active?.items ?? [], (item) => this.recentSeen.add(item.id));
    this.agentSeen = new Set();
    for (const agent of this.parser.agents) for (const step of agent.steps ?? []) this.agentSeen.add(step.id);
    this.archivedImages = new Map(checkpoint.images);
    this.journalImages = new Map(checkpoint.journalImages);
  }

  private apply(entries: RecordEntry[], size = 0): void {
    if (this.disposed) return;
    this.readSince += size;
    this.heldSince += size;
    this.readTotal += size;
    let changed = false;
    for (const entry of entries) {
      // 去重按 key：同一件事从两个来源各报一次（分叉抄录、轮询重读）也只算一次。
      if (this.seenKeys.has(entry.key)) continue;
      this.seenKeys.add(entry.key);
      if (this.seenKeys.size > SEEN_KEYS) this.seenKeys.delete(this.seenKeys.values().next().value!);
      const at = entry.at ?? this.lastAt ?? this.now();
      this.lastAt = at;
      if (entry.boundary) {
        // A try that ended with nothing drawn: the turn ends as its last try did. A failure that is no try (the phone's own end mark) says nothing new.
        if (this.lastBoundaryRetries && (entry.boundary.kind !== 'turn_failed' || entry.boundary.retries)) this.parser.goOnAfterFailure();
        this.lastBoundaryMessageId = entry.boundary.messageId ?? null;
        this.lastBoundaryRetries = entry.boundary.kind === 'turn_failed' && entry.boundary.retries === true;
        // 边界不是内容：它不进时间线，只把当前这一轮关掉并给它结局。没有活着的一轮时 reducer 自己 no-op。
        this.parser.settleTurn(outcomeOf(entry.boundary), at);
      } else if (entry.event) {
        const event = guguToolEvent(entry.event, this.record.locator.toolNames);
        this.keepImageOrigins(entry.imageOrigins, event);
        // The turn an entry opens is named by the record (`RecordEntry.turn`, else its key), not by counting turns.
        const timed = event.kind === 'compaction' && entry.at === undefined ? { ...event, unclocked: true as const } : event;
        this.parser.pushRecordEvent(timed, at, { messageId: this.lastBoundaryMessageId, retries: this.lastBoundaryRetries }, { key: entry.turn ?? entry.key, opens: entry.turn !== undefined });
        // Making room is part of trying again; anything else ends the wait: the agent went on, or was given something new.
        if (event.kind !== 'compaction') this.lastBoundaryRetries = false;
        this.recordTurnActions(at);
        this.recordSubagentActions(at);
        this.trackQuestion(event, at);
      }
      changed = true;
    }
    if (!changed) return;
    this.pruneActions();
    this.merged = null;
    this.drain();
    this.changed({});
  }

  /** A named record may have left memory before its first journal line. Adopt that position
   * for this line and all revisions. Counted ids restart with a runtime and cannot be matched. */
  private storedLinePosition(key: string, turn: TranscriptTurn): number | undefined {
    if (this.journalKeys.has(key)) return undefined;
    const existing = this.storedLines.get(key);
    if (existing !== undefined || turn.referenceId === undefined) return existing;
    const record = `record:${turn.id}`;
    const position = this.storedLines.get(record);
    if (position !== undefined) {
      this.storedLines.delete(record);
      this.storedLines.set(key, position);
    }
    return position;
  }

  private rememberStoredLine(turn: TranscriptTurn, line: JournalTurn | null): void {
    if (line) this.storedLines.set(line.key, turn.seq);
    else if (this.journalSource && turn.referenceId !== undefined) this.storedLines.set(`record:${turn.id}`, turn.seq);
  }

  private applyJournal(entries: RecordEntry[]): void {
    if (this.disposed) return;
    let changed = false;
    for (const entry of entries) {
      if (entry.revert) {
        if (!this.revertJournal(entry.revert, entry.at!)) { this.reset('journal', 'source_replaced'); return; }
        changed = true;
        continue;
      }
      if (entry.record) { this.deps.onRecordNamed?.(entry.record); continue; }
      if (!entry.committed) continue;
      if (entry.src !== undefined && (this.ownSegment || this.deps.onNextRecord) && entry.src > (this.ownSegment?.src ?? -1)) { this.goingOn(entry.src); continue; }
      const stored = this.storedLinePosition(entry.key, entry.committed);
      if (stored !== undefined) { this.replaceStored(stored, entry.committed, entry.imageOrigins); continue; }
      this.keepJournal(entry.key, entry.committed, entry.line, entry.imageOrigins);
      changed = true;
    }
    if (!changed) return;
    this.merged = null;
    this.drain();
    this.changed({});
    // A turn the journal now holds: its agent may have written its record by now.
    if (this.recordAbsent && !this.suspended) void this.lookForRecord();
  }

  /**
   * A journal line read: in its place by when it ran, after those that ran as early (the order it was read in). A line
   * that holds a turn again (a revision of it) takes the earlier one's place. Read first, it is kept as its skeleton.
   */
  private keepJournal(key: string, turn: TranscriptTurn, line: RecordLine | undefined, origins?: RecordEntry['imageOrigins']): void {
    const skeleton = this.suspended && line !== undefined && this.journalSource?.readCommitted !== undefined;
    // A skeleton holds no picture: its places are found again when it is read back (`readBack`). A whole turn holds
    // none either where its places are known (@@@tail-pictures-left).
    const places = new Map<string, RecordImageRef>();
    if (!skeleton) keepCommittedOrigins(places, turn, origins);
    const known = this.journalKeys.get(key);
    if (known) this.journal.splice(this.journal.indexOf(known), 1);
    if (line) this.journalPath = line.path;
    const held = skeleton ? journalSkeleton(turn) : this.picturesLeft(turn, places);
    const kept: JournalTurn = { key, turn: held, ...(line ? { line } : {}), whole: !skeleton };
    const from = ranFrom(turn) ?? -Infinity;
    let low = 0;
    let high = this.journal.length;
    while (low < high) { const middle = (low + high) >> 1; if ((ranFrom(this.journal[middle]!.turn) ?? -Infinity) <= from) low = middle + 1; else high = middle; }
    this.journal.splice(low, 0, kept);
    this.journalKeys.set(key, kept);
    this.journalRevision += 1;
  }

  /**
   * A revert the journal holds (`JournalRevert`): the journal turn of the person's message `anchor` and every one after
   * it leave, and the last turn kept says how many went (`markHistoryReverted`). No such message among the turns held,
   * those from `startedAt` on leave. False when a turn that leaves may be in the store already: the fold is read again
   * from the start, where the revert is read before anything is stored.
   */
  private revertJournal(revert: JournalRevert, at: number): boolean {
    const from = journalRevertIndex(this.journal, revert, this.storedOwn > 0);
    if (this.storedOwn > 0 && from <= 0) return false;
    if (from < 0) return true;
    const removed = this.journal.slice(from);
    const kept = this.journal.slice(0, from);
    this.unsaid.push(...removed.flatMap(({ turn }) => shownEchoes(this.shownEcho)(turn)));
    const asked = removed.filter(({ turn }) => turn.items.some((item) => item.kind === 'message' && item.role === 'user')).length;
    for (const one of removed) this.journalKeys.delete(one.key);
    this.journal = kept;
    const last = kept.findLast(({ turn }) => !turn.items.some((item) => item.kind === 'message' && item.ownerNotification));
    if (last && asked > 0) {
      last.turn = markHistoryReverted(last.turn, asked, at);
      if (!last.whole) last.reverted = [...(last.reverted ?? []), { count: asked, at }];
    }
    this.journalRevision += 1;
    return true;
  }

  /**
   * The journal turns of the tail read back whole: a reader draws them as they are. @@@tail-pictures-left - their
   * pictures stay in the journal where they were read (`picturesLeft`): a fold kept open holds each turn's words, not
   * its pictures, or every open fold would hold its tail's pictures (a 70 MB line held per fold, 12-16).
   */
  private async wholeTail(): Promise<void> {
    const skeletons = this.fold().value.flatMap(({ line }) => line === null ? [] : [this.fold().lines[line]!]).filter((one) => !one.whole);
    if (skeletons.length === 0) return;
    for (const one of skeletons) {
      const places = new Map<string, RecordImageRef>();
      const whole = await this.readBack(one, places);
      // Not read back: it stays a skeleton, read back again with the tail next time (and no checkpoint names it).
      if (whole === null || this.journalKeys.get(one.key) !== one) continue;
      one.turn = this.picturesLeft(whole, places);
      one.whole = true;
    }
    this.journalRevision += 1;
    this.merged = null;
  }

  /**
   * A journal turn whole, read back from its line, tried again once; null when its line holds another turn now, is gone or
   * cannot be read: never its skeleton, which a reader would take for the turn.
   */
  private async readBack(one: JournalTurn, origins: Map<string, RecordImageRef>): Promise<TranscriptTurn | null> {
    if (one.whole || !one.line) return one.turn;
    for (let tries = 1; tries <= READ_BACK_TRIES; tries += 1) {
      const found = await this.journalSource?.readCommitted?.(one.line).catch((error: unknown) => { this.deps.onError?.(error); return null; });
      if (found?.key === one.key) {
        keepCommittedOrigins(origins, found.committed, found.imageOrigins);
        return (one.reverted ?? []).reduce((turn, { count, at }) => markHistoryReverted(turn, count, at), found.committed);
      }
    }
    this.deps.onError?.(new Error(`turn fold: journal line of ${one.key} could not be read back`));
    return null;
  }

  private keepImageOrigins(origins: RecordEntry['imageOrigins'], event: NormalizedEvent): void {
    if (!origins || event.kind !== 'tool_update') return;
    event.images?.forEach((image, index) => {
      const origin = origins.at(index);
      if (origin) this.imageOrigins.set(image.data, origin);
    });
  }

  /**
   * A source starting over (a record replaced or rolled back, a journal rewritten by a revert) reads itself again from
   * its start. With nothing stored yet, only what came from it is dropped, here and now, and it is folded again as it is
   * sent; once turns are stored, the other source's turns in them are gone from memory too, and both are read again from
   * their start (`refold`), in a new generation of the store.
   */
  private reset(which: 'record' | 'journal', reason: Extract<RecordResetReason, 'source_replaced' | 'source_unreadable'>): void {
    if (this.disposed) return;
    if (this.restarting) { this.again = true; return; }
    if (this.storedOwn > 0) {
      this.restarting = this.refold(reason);
      return;
    }
    if (which === 'record') {
      this.newRead(false);
      // Read again, the record is as first read: a journal turn leaves only once the record has gone past it.
      const record = this.record;
      if (!this.suspended && record.catchUp) {
        this.reading = true;
        void record.catchUp().catch((error: unknown) => this.deps.onError?.(error)).finally(() => {
          if (record !== this.record || this.disposed) return;
          this.reading = false;
          this.merged = null;
          this.drain();
          this.changed({});
        });
      }
    } else {
      this.clearJournal();
      // An empty store still has a checkpointed tail. Its readers must discard the old epoch too.
      this.startGeneration();
    }
    this.merged = null;
    // Not said at once: the source sends what it read again right after, and the change then shows it whole. A record
    // that was deleted sends nothing more, so a tick later it is said anyway.
    this.resetPending = reason;
    if (!this.suspended) {
      const timer = setTimeout(() => { if (this.resetPending) this.changed({}); }, 0);
      if (typeof timer === 'object') timer.unref?.();
    }
  }

  private newRead(clearJournal: boolean): void {
    this.clearRecord();
    if (clearJournal) this.clearJournal();
    this.startGeneration();
  }

  private startGeneration(): void {
    this.stored = this.firstStored();
    this.lost = 0;
    this.epochValue = this.ownSegment?.base ? this.newGeneration() : this.stored.generation;
    this.writing = new Map();
    this.merged = null;
  }

  private clearJournal(): void {
    this.journal = [];
    this.told = new Set();
    this.journalImages = new Map();
    this.journalKeys = new Map();
    this.journalRevision += 1;
    this.cover = [];
    this.storedLines = new Map();
  }

  private clearRecord(): void {
    this.parser = new AcpTranscriptParser({ sessionId: this.deps.sessionId });
    this.parked = [];
    this.seenKeys = new Set();
    this.lastAt = null;
    this.lastBoundaryMessageId = null;
    this.lastBoundaryRetries = false;
    this.questionMap = new Map();
    this.questionsAwaitingInput = new Map();
    this.recent = new Map();
    this.seenTurn = null;
    this.recentSeen = new Set();
    this.agentSeen = new Set();
    this.imageOrigins = new Map();
    this.archivedImages = new Map();
  }

  private async refold(reason: Extract<RecordResetReason, 'source_replaced' | 'source_unreadable'>): Promise<void> {
    do {
      this.again = false;
      this.record.stop();
      this.journalSource?.stop();
      const fresh = this.deps.reopen!();
      this.record = fresh.source;
      this.journalSource = fresh.journal;
      this.newRead(true);
      try {
        await this.read(undefined);
      } catch (error) {
        this.deps.onError?.(error);
      }
    } while (this.again && !this.disposed);
    this.restarting = null;
    if (!this.disposed) this.changed({ reset: reason });
  }

  /** The journal turns of the tail with references the record does not hold, not told yet (`FoldChange.missing`). */
  private missingToTell(): FoldMissing[] {
    // No record yet (`recordAbsent`): it is not missing what its agent has not written; the fold is read again once it is.
    return this.missingRefs().filter(({ line, refs }) => {
      const told = `${line}\n${refs.join('\n')}`;
      if (this.told.has(told)) return false;
      this.told.add(told);
      return true;
    });
  }

  private changed(change: FoldChange): void {
    if (this.disposed) return;
    const questions = [...this.changedQuestions];
    this.changedQuestions.clear();
    const reset = change.reset ?? this.resetPending;
    this.resetPending = null;
    const left = [...this.left.values()];
    this.left = new Map();
    const missing = this.suspended ? [] : this.missingToTell();
    const said = this.suspended || this.restarting ? [] : this.saidToTell(left);
    const unsaid = this.unsaid;
    this.unsaid = [];
    // A reader told of a reset reads the whole again.
    const next: FoldChange = { ...(reset ? { reset } : filled({ left: left.map(({ turn }) => turn), said, unsaid })), ...filled({ questions, missing }) };
    if (this.restarting && !reset) return;
    if (this.suspended) {
      // The first read is one change, however many batches it came in.
      this.pending = { ...this.pending, ...next, questions: [...(this.pending?.questions ?? []), ...questions] };
      return;
    }
    for (const listener of [...this.listeners]) listener(next);
  }

  // ─── folding ─────────────────────────────────────────────────────────────

  /** The record's turns and the journal's, merged (`foldJournal`), each numbered from the store's count. */
  private fold(): { lines: JournalTurn[]; value: FoldedTurn[]; tail: TranscriptTurn[] } {
    const history = this.parser.history;
    const active = this.parser.activeTurn;
    const kept = this.merged;
    if (kept && kept.history === history && kept.active === active && kept.journal === this.journalRevision && kept.sent === this.sent.revision
      && kept.hostEnds === this.hostEnds) return kept;
    const all = this.sent.restoreRows(this.withHostEnds(active ? [...history, active] : [...history]));
    const parked = this.parkedRows();
    const shown = all.filter(({ turn }) => !this.coveredByStored(turn) && !parked.has(turn.id));
    // While the record is first read, only the journal turns it has gone past (or that ran with no time) can be merged.
    const frontier = this.frontier(all);
    // A message held while its session was lost, copied by a restart as a turn of its own, steps aside where the turn it
    // went into is drawn (`withoutRanInserts`); the host's running turn does the same in the timeline.
    const known = frontier === null ? this.journal : this.journal.slice(0, this.journalBefore(frontier));
    const drawn = new Set(withoutRanInserts(known.map(({ turn }) => turn)));
    const lines = known.filter(({ turn }) => drawn.has(turn));
    const value = foldJournal(shown.map(({ turn }) => turn), lines.map(({ turn }) => turn), this.readAt)
      .map((one) => ({ ...one, rows: one.rows.flatMap((row) => shown[row]!.rows) }));
    const tail = value.map(({ turn }, index) => this.withSeq(turn, this.stored.count + index));
    this.merged = { history, active, journal: this.journalRevision, sent: this.sent.revision, hostEnds: this.hostEnds, lines, value, tail };
    return this.merged;
  }

  /** While the record is first read: when its newest turn began; a turn after it may still be covered by one not read yet. */
  private frontier(rows: readonly { turn: TranscriptTurn }[]): number | null {
    if (!this.reading) return null;
    for (let row = rows.length - 1; row >= 0; row -= 1) { const from = ranFrom(rows[row]!.turn); if (from !== undefined) return from; }
    return -Infinity;
  }

  /** How many journal turns ran before `at`. */
  private journalBefore(at: number): number {
    let low = 0;
    let high = this.journal.length;
    while (low < high) { const middle = (low + high) >> 1; if ((ranFrom(this.journal[middle]!.turn) ?? -Infinity) < at) low = middle + 1; else high = middle; }
    return low;
  }

  /** The record's turns with what only the host knows of them: how a turn ended, and what its person sent. */
  private recordTurns(turns: TranscriptTurn[]): TranscriptTurn[] {
    return this.sent.restore(this.withHostEnds(turns));
  }

  private withHostEnds(turns: TranscriptTurn[]): TranscriptTurn[] {
    return this.hostEnds.length ? turns.map((turn) => {
      const cached = this.hostEnded.get(turn);
      if (cached) return cached;
      const next = applyHostTurnEnd(turn, this.hostEnds);
      this.hostEnded.set(turn, next);
      return next;
    }) : turns;
  }

  /** A record turn a journal turn already in the store covers: its copy came late, and that turn was drawn without it. */
  private coveredByStored(turn: TranscriptTurn): boolean {
    if (this.cover.length === 0) return false;
    const ids = new Set([`turn:${turn.id}`, ...ownIds(turn)]);
    const began = ranFrom(turn);
    return this.cover.some((one) => one.ids.some((id) => ids.has(id))
      || (one.from !== null && began !== undefined && began >= one.from && began <= (one.until ?? Infinity)));
  }

  /**
   * @@@no-resident-turns - a merged turn goes to the store as soon as it has settled, and leaves memory with the
   * record's and the journal's turns it was drawn from: memory keeps the record's turn in progress, and the last turn
   * while the other source may still fill it in (`complete`). The store's last segment is appended to as turns join
   * it. While the record is first read, only whole segments go (one write each), or what was read from a few MB of it
   * (`settled`), and the rest once it is read.
   * A turn whose call still runs (a background subagent) goes too, and is parked (`Parked`): the turns after it are not
   * held behind it.
   */
  private drain(): void {
    const store = this.deps.turnStore;
    if (!store || (this.suspended && !this.reading)) return;
    if (this.storeFailed) { this.letGoUnwritten(); return; }
    this.writeParked(store);
    const { value, tail, lines } = this.fold();
    const start = this.stored.count;
    // A closed fold (an earlier record, `close`) holds nothing: its record has no next turn.
    const cut = this.closed ? value.length : this.settled(value, start);
    if (cut <= 0) return;
    const size = this.heldSince;
    this.heldSince = 0;
    this.readSince = 0;
    const leaving = value.slice(0, cut);
    const generation = this.stored.generation;
    const origins = this.takeOrigins(leaving.map(({ turn }) => turn));
    const committed = this.parser.history;
    const parking: Parked[] = [];
    const ends = [...this.stored.ends];
    // Readers are told each turn as written (`FoldChange.left`): its journal turn read back whole, never the skeleton the
    // tail may hold it as (a turn read while the fold first read, leaving in the drain that ends that read).
    const tell = !this.suspended;
    for (let first = 0; first < cut;) {
      const index = Math.floor((start + first) / TIMELINE_SEGMENT_TURNS);
      const until = Math.min(cut, (index + 1) * TIMELINE_SEGMENT_TURNS - start);
      const parts = leaving.slice(first, until).map(({ rows, line }, offset) =>
        ({ turn: tail[first + offset]!, line: line === null ? null : lines[line]!, records: rows.map((row) => committed[row]!) }))
        // Read now: what names the record's messages goes once their turns are written (`HostPrompts.forget`).
        .map((part) => ({ ...part, native: this.nativeEchoes(part.records) }));
      const readingBack = new Map<JournalTurn, Parked>();
      for (const { turn, line, records } of parts) {
        this.rememberStoredLine(turn, line);
        if (records.length === 0 || !hasRunningItem(turn.items)) continue;
        const one: Parked = { seq: turn.seq, rows: records.map((row) => row.id), journal: line?.turn ?? null, written: records, ...(line && !line.whole ? { reading: true as const } : {}) };
        parking.push(one);
        if (one.reading) readingBack.set(line!, one);
      }
      // Built (its journal turns read back whole) only when the segment before it is written: built at once, every
      // segment queued behind the writes would hold its turns whole, and a first read of a large journal outruns the disk.
      const built = this.writes.then(async () => {
        // Nothing more is read back for a store that failed, or for a generation the fold no longer writes.
        if (this.storeFailed || this.stored.generation !== generation) throw new SegmentDropped();
        const own = await this.segmentOf(parts, origins, (line, whole) => {
          const one = readingBack.get(line);
          // A later line of it, read meanwhile (`replaceStored`), is what it is drawn from now.
          if (one?.reading) { one.journal = whole; delete one.reading; }
        });
        if (tell && this.stored.generation === generation) {
          for (const one of own.turns) this.left.set(one.turn.id, one);
          this.changed({});
        }
        return own;
      });
      const parked = new Set(parking.flatMap(({ written }) => written ?? []));
      // Once written, what named its record turns goes too: they are not folded again but from the start.
      this.writeSegment(store, generation, index, built, () => this.sent.forget(parts.flatMap(({ records }) => records).filter((one) => !parked.has(one))));
      ends[index] = parts.reduce<number | null>((latest, { turn }) => { const from = ranFrom(turn); return from === undefined || (latest !== null && latest >= from) ? latest : from; }, ends[index] ?? null);
      first = until;
    }
    this.unwritten += size;
    void this.writes.then(() => { this.unwritten -= size; });
    const left = this.leave(leaving, lines, new Set(parking.flatMap(({ rows: ids }) => ids)));
    this.stored = { generation, count: start + cut, records: this.stored.records + left.length, ends };
    this.forgetRecordTurns(left);
    this.park(parking);
    this.merged = null;
  }

  /**
   * The journal turns and the record's turns that go with `leaving` (but those that `stay`) leave memory; the record's
   * turns are returned, for the reducer to let go of once the count they go after is set.
   */
  private leave(leaving: readonly FoldedTurn[], lines: readonly JournalTurn[], stay: ReadonlySet<string>): TranscriptTurn[] {
    const committed = this.parser.history;
    const rows = new Set(leaving.flatMap(({ rows: one }) => one));
    // Record turns a stored journal turn covered (`coveredByStored`) leave with the turns after them.
    const last = Math.max(-1, ...rows);
    const left = committed.filter((turn, row) => !stay.has(turn.id) && (rows.has(row) || (row < last && this.coveredByStored(turn))));
    const leftLines = this.leavingLines(leaving, lines);
    this.journal = this.journal.filter((one) => !leftLines.has(one));
    for (const one of leftLines) this.journalKeys.delete(one.key);
    this.journalRevision += 1;
    this.cover = [...this.cover, ...[...leftLines].map(({ turn }) => ({ ids: [`turn:${turn.id}`, ...ownIds(turn)], from: ranFrom(turn) ?? null,
      until: turn.endedAt ?? null }))].slice(-COVER_TURNS);
    return left;
  }

  /**
   * With the store failed (`storeFailed`), memory holds at most `FAILED_STORE_TURNS` settled turns: the oldest past it
   * are let go unwritten, and every turn before them is `lost` to readers.
   */
  private letGoUnwritten(): void {
    const { value, lines } = this.fold();
    const start = this.stored.count;
    const cut = this.settled(value, start, false) - FAILED_STORE_TURNS;
    if (cut <= 0) return;
    const left = this.leave(value.slice(0, cut), lines, new Set());
    this.sent.forget(left);
    this.stored = { ...this.stored, count: start + cut, records: this.stored.records + left.length };
    this.lost = this.stored.count;
    this.forgetRecordTurns(left);
    this.merged = null;
  }

  /**
   * How many merged turns leave now: those settled, and while the record is first read only whole segments of them
   * (`whole`: they are written, one write a segment), unless they were read from more than `SETTLED_READ_CHARS` of it:
   * a segment of long turns is not held whole until its last turn is read.
   */
  private settled(value: readonly FoldedTurn[], start: number, whole = true): number {
    const history = this.parser.history.length;
    const newest = this.newestInside(value);
    let cut = 0;
    while (cut < value.length) {
      const { rows, line, waiting } = value[cut]!;
      // The record's turn in progress is its last row.
      if (rows.some((row) => row >= history)) break;
      // A failure its harness may still go on from: that turn is opened again (`pushRecordEvent`), so it stays.
      if (this.lastBoundaryRetries && rows.includes(history - 1)) break;
      // The last turn: held while a source still lacks it, or the record has not yet written what it refers to
      // (`FoldedTurn.waiting`): stored, a turn is drawn settled (`foldJournal`) and never drawn again.
      if (cut === value.length - 1 && (waiting || !this.complete(rows.length > 0, line !== null))) break;
      if (this.awaitsLine(value, cut, newest)) break;
      // Held while what the runtime drew of it may still be written in its line (`FoldChange.missing`), not for long.
      if (value[cut]!.missing && !this.recordAbsent && value.length - cut <= HELD_FOR_FILL_TURNS) break;
      cut += 1;
    }
    return whole && this.reading && this.readSince < SETTLED_READ_CHARS ? Math.floor((start + cut) / TIMELINE_SEGMENT_TURNS) * TIMELINE_SEGMENT_TURNS - start : cut;
  }

  /**
   * The record's newest turn, when it waits for its line as the last turn does: a turn with no record began before it
   * ended (an owner notification, journaled as it was sent: its line comes after that one), or it has no end yet and is
   * not running: until the record's next turn. -1 when it does not.
   */
  private newestInside(value: readonly FoldedTurn[]): number {
    const newest = value.findLastIndex(({ rows }) => rows.length > 0);
    const after = value[newest + 1]?.turn;
    return newest >= 0 && after !== undefined && (ranFrom(after) ?? Infinity) <= (value[newest]!.turn.endedAt ?? Infinity) ? newest : -1;
  }

  /**
   * Whether the turn at `at` waits for its line: the record's newest turn that waits as the last turn does
   * (`newestInside`), or a turn the host ran (named by its receipts, `HostPrompts.restore`) until a later line is
   * written or the host runs a later turn. A turn begun before this one ended is not that later one: a message sent
   * to interrupt a turn is in the record before that turn's line is written. A runtime that dies mid-turn has its agent end the turn in the record at once,
   * and its line is written only when the worker restarts (`commitLeftRunningTurns`): stored first, the record's copy is
   * drawn on its own, and the line again beside it. A later turn the host ran comes from the restarted worker, after that
   * commit: a line still missing then is not coming, and the turn is not held for it.
   */
  private awaitsLine(value: readonly FoldedTurn[], at: number, newestInside: number): boolean {
    const { turn, rows, line } = value[at]!;
    if (at === newestInside && !this.complete(true, line !== null)) return true;
    return line === null && rows.length > 0 && turn.referenceId !== undefined && this.journalSource !== null
      && !value.slice(at + 1).some((one) => one.line !== null
        || (one.turn.referenceId !== undefined && (ranFrom(one.turn) ?? -Infinity) > (turn.endedAt ?? Infinity)));
  }

  /** The journal turns that leave with `leaving`: those drawn in them, and a copy that stepped aside before the last. */
  private leavingLines(leaving: readonly FoldedTurn[], lines: readonly JournalTurn[]): Set<JournalTurn> {
    const leftLines = new Set(leaving.flatMap(({ line }) => line === null ? [] : [lines[line]!]));
    const until = ranFrom(leaving.at(-1)!.turn);
    if (until !== undefined) for (const one of this.journal) if (!lines.includes(one) && (ranFrom(one.turn) ?? -Infinity) < until) leftLines.add(one);
    return leftLines;
  }

  /**
   * Whether the last turn has all it will get: the record's copy and the journal's line, of a session that has both.
   * While one source lacks it the other may still bring it, and it waits, as the turn in progress does.
   */
  private complete(recorded: boolean, journaled: boolean): boolean {
    return (recorded || this.recordAbsent) && (journaled || !this.journalSource);
  }

  /** The pictures' places in the record of turns that leave, taken now: the turns are written once their journal turns are read back. */
  private takeOrigins(turns: readonly TranscriptTurn[]): Map<string, RecordImageRef> {
    const origins = new Map<string, RecordImageRef>();
    forEachImage(turns, (data) => {
      const origin = this.imageOrigins.get(data);
      if (origin) origins.set(data, origin);
      this.imageOrigins.delete(data);
    });
    return origins;
  }

  /** The reducer lets go of record turns that went to the store: it numbers new ones on from them. */
  private forgetRecordTurns(left: readonly TranscriptTurn[]): void {
    if (left.length === 0) return;
    const state = this.parser.snapshotState();
    const leftSet = new Set(left);
    this.parser.restoreState({ ...state, transcript: { ...state.transcript, committed: state.transcript.committed.filter((turn) => !leftSet.has(turn)) } });
    this.parser.setTurnIndexBase(this.stored.records);
  }

  /** Turns parked now join the parked ones; past `PARKED_TURNS` the oldest is let go as it was last written. */
  private park(parking: readonly Parked[]): void {
    if (parking.length === 0) return;
    this.parked.push(...parking);
    while (this.parked.length > PARKED_TURNS) this.unpark(this.parked.shift()!);
  }

  private unpark(one: Parked): void {
    const ids = new Set(one.rows);
    const rows = this.parser.history.filter((turn) => ids.has(turn.id));
    this.stored = { ...this.stored, records: this.stored.records + rows.length };
    this.sent.forget(rows);
    this.forgetRecordTurns(rows);
  }

  /** The record turns of parked turns, by id: drawn at their stored place only (`writeParked`), not in the tail. */
  private parkedRows(): ReadonlySet<string> {
    return new Set(this.parked.flatMap(({ rows }) => rows));
  }

  /**
   * A parked turn whose record turns changed is written again at its place, and is told to readers as a turn that left;
   * once its call has ended it is no longer parked. One whose record turns are gone (the record read again) is dropped.
   */
  private writeParked(store: TimelineTurnStore): void {
    if (this.parked.length === 0) return;
    const byId = new Map(this.parser.history.map((turn) => [turn.id, turn]));
    for (const one of [...this.parked]) {
      // Its journal turn is read back whole with its segment first: written before, it would be written as its skeleton.
      if (one.reading) continue;
      const rows = one.rows.map((id) => byId.get(id));
      if (rows.some((row) => row === undefined)) { this.parked.splice(this.parked.indexOf(one), 1); continue; }
      const records = rows as TranscriptTurn[];
      if (one.written && records.every((row, index) => row === one.written![index])) continue;
      one.written = records;
      const drawn = one.journal ? foldJournal(this.recordTurns(records), [one.journal]).find((each) => each.line === 0)?.turn ?? one.journal : this.recordTurns(records)[0]!;
      const turn = this.withSeq(drawn, one.seq);
      const again: StoredTurn = { turn, native: this.nativeEchoes(records) };
      this.writeAgain(store, again);
      if (!this.suspended) this.left.set(turn.id, again);
      if (!hasRunningItem(turn.items)) {
        this.parked.splice(this.parked.indexOf(one), 1);
        this.unpark(one);
      }
    }
    this.merged = null;
  }

  /**
   * @@@stored-line-replace - A line read for a turn already stored (a revision of it, or its references filled in) is
   * drawn as a cold fold that read it before storing the turn draws it: with what the record gave the turn, not with what
   * the line before it said. A parked turn still has its record turns: it is drawn from them (`writeParked`). Any other
   * kept only the turn as drawn, so the record's part is that turn without what a line alone gives it: its terminals
   * (the record's are the runtime's own, which a v2 line keeps), and each call the line holds whole (a v2 line holds whole
   * only a call its record lacks, `@@@legacy-whole-calls`). Then written again at its place and told to readers as a turn
   * that left; its pictures go by their places, as `keepJournal`'s do.
   */
  private replaceStored(seq: number, line: TranscriptTurn, origins?: RecordEntry['imageOrigins']): void {
    const store = this.deps.turnStore!;
    const places = new Map<string, RecordImageRef>();
    keepCommittedOrigins(places, line, origins);
    const parked = this.parked.find((one) => one.seq === seq);
    if (parked) {
      parked.journal = line;
      delete parked.reading;
      delete parked.written;
      for (const [data, ref] of places) this.imageOrigins.set(data, ref);
      this.writeParked(store);
      if (!this.suspended) this.changed({});
      return;
    }
    const generation = this.stored.generation;
    this.replacing = this.replacing.then(async () => {
      if (this.storeFailed || this.stored.generation !== generation) return;
      const [stored] = await this.storedTurns(seq, seq + 1);
      if (this.disposed || this.stored.generation !== generation) return;
      if (!stored) throw new Error(`turn fold: stored turn ${seq} of a journal line read again is not in the store`);
      const drawn = foldJournal([recordPart(stored.turn, line)], [line], this.readAt, true).find((one) => one.line === 0)?.turn ?? line;
      const again: StoredTurn = { ...stored, turn: this.withSeq(drawn, seq) };
      this.writeAgain(store, again, places);
      if (!this.suspended) {
        this.left.set(again.turn.id, again);
        this.changed({});
      }
    }).catch((error: unknown) => this.deps.onError?.(error));
  }

  /** Every stored turn replaced by a later line of it (`replaceStored`) is on its way to the store, those queued meanwhile too. */
  private async replaced(): Promise<void> {
    let last: Promise<void> | null = null;
    while (last !== this.replacing) { last = this.replacing; await last; }
  }

  /** A stored turn written again at its place, in the segment it is in. */
  private writeAgain(store: TimelineTurnStore, one: StoredTurn, places?: ReadonlyMap<string, RecordImageRef>): void {
    const index = Math.floor(one.turn.seq / TIMELINE_SEGMENT_TURNS);
    const generation = this.stored.generation;
    const origins = new Map([...this.takeOrigins([one.turn]), ...(places ?? [])]);
    const built = this.writes.then(() => {
      if (this.storeFailed || this.stored.generation !== generation) throw new SegmentDropped();
      return this.leaveImages([one], origins);
    });
    this.writeSegment(store, generation, index, built, () => {});
  }

  /**
   * Turns to the end of their segment in the store once built, after the writes before it; a read of the segment waits
   * until they are on disk. A write that fails is tried again; one that still fails ends the store for this fold
   * (`storeFailed`): held, its turns would stay in memory for good, and a checkpoint could not name them. What went to
   * the store is let go (`lost`), at most `FAILED_STORE_TURNS` settled turns are held from then on, and the last good
   * checkpoint stays for a reopen.
   */
  private writeSegment(store: TimelineTurnStore, generation: string, index: number, built: Promise<TimelineSegment>, written: () => void): void {
    const appended = built.then(async (segment) => {
      // A disposed fold writes no checkpoint (`checkpoint()`), so nothing would name these turns; and its owner may be
      // removing the store (@@@written-after-dispose).
      if (this.disposed) throw new SegmentDropped();
      // An append cut short is cut from the file by the next (@@@segment-lines), and a turn appended twice is one turn.
      for (let tries = 1; ; tries += 1) {
        try { return await store.append(generation, index, segment); } catch (error) { if (tries >= WRITE_TRIES) throw error; }
      }
    }).then(
      () => { if (this.stored.generation === generation) { if (this.writing.get(index) === appended) this.writing.delete(index); written(); } },
      (error: unknown) => this.failStore(error, generation));
    this.writing.set(index, appended);
    this.writes = appended;
  }

  private failStore(error: unknown, generation: string): void {
    if (error instanceof SegmentDropped) return;
    this.deps.onError?.(error);
    if (this.storeFailed || this.disposed || this.stored.generation !== generation) return;
    this.storeFailed = true;
    this.lost = this.stored.count;
    this.writing = new Map();
    for (const one of this.parked) this.unpark(one);
    this.parked = [];
    this.changed({});
  }

  /**
   * A stored segment: each turn as merged, a journal turn kept as its skeleton read back whole and merged again with the
   * record's turns it was drawn with; settled tool pictures left in the record where their places are known.
   */
  private async segmentOf(parts: { turn: TranscriptTurn; line: JournalTurn | null; records: TranscriptTurn[]; native: InputEcho[] }[],
    origins: ReadonlyMap<string, RecordImageRef>, readBack?: (line: JournalTurn, whole: TranscriptTurn) => void): Promise<TimelineSegment> {
    const turns: StoredTurn[] = [];
    // A journal turn read back brings its pictures' places in its line: left there as the record's are.
    const places = new Map(origins);
    for (const { turn, line, records, native } of parts) {
      if (line?.whole) this.resolved(line, line.turn, records);
      if (!line || line.whole) { turns.push({ turn, native }); continue; }
      const read = await this.readBack(line, places);
      if (read === null) this.unread = this.stored.generation;
      const whole = read ?? line.turn;
      if (read !== null) { readBack?.(line, read); this.resolved(line, read, records); }
      const drawn = foldJournal(this.recordTurns(records), [whole], this.readAt, true).find((one) => one.line === 0)?.turn ?? whole;
      turns.push({ turn: { ...drawn, seq: turn.seq }, native });
    }
    return this.leaveImages(turns, places);
  }

  /** The tail's journal turns read from lines, told as `segmentOf` tells a stored one (`TurnFoldDeps.journalResolved`). */
  async resolveTail(): Promise<void> {
    if (!this.deps.journalResolved) return;
    const { value, lines } = this.fold();
    const committed = this.parser.history;
    const active = this.parser.activeTurn;
    for (const { line, rows } of value) {
      if (line === null) continue;
      const one = lines[line]!;
      const whole = await this.readBack(one, new Map());
      if (whole !== null) this.resolved(one, whole, rows.flatMap((row) => committed[row] ?? active ?? []));
    }
  }

  /** `TurnFoldDeps.journalResolved` of a journal turn read from its line, with the record's turns it was drawn with. */
  private resolved(line: JournalTurn, whole: TranscriptTurn, records: readonly TranscriptTurn[]): void {
    if (!this.deps.journalResolved || !line.line) return;
    const skeleton = decodeJournalTurn(encodeJournalTurn(whole, true));
    if (!skeleton) return;
    const missing = foldJournal(this.recordTurns([...records]), [skeleton], this.readAt, true).find((one) => one.line === 0)?.missing ?? [];
    this.deps.journalResolved(line.line, missing);
  }

  // ─── the record's questions ──────────────────────────────────────────────

  /**
   * 提问型工具调用 → 一条待结算。ACP 里提问走的是请求应答，记录里只剩工具调用本身；不在这里认回来，手机就没有任何
   * 依据知道"这一步在等人回答"。provider 自己把这条工具调用做完了 ⇒ 有人答了 = 已经在别处答了;没答 = 作废。
   * 答没答按工具判,判据只在 `questionAnswered`。A host's claim on it is the host's own (`SessionTimeline.settle`).
   */
  private trackQuestion(update: NormalizedEvent, at: number): void {
    if (update.kind === 'tool_call') this.openQuestion(update, at);
    else if (update.kind === 'tool_update') {
      this.fillLateQuestion(update, at);
      this.closeQuestion(update, at);
    }
  }

  private openQuestion(update: Extract<NormalizedEvent, { kind: 'tool_call' }>, at: number): void {
    const question = readQuestion(update);
    if (!question || this.questionMap.has(question.itemId)) return;
    if (question.kind === 'question' && !question.questions) this.questionsAwaitingInput.set(question.itemId, question.toolName);
    this.putQuestion({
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
    const pending = this.questionMap.get(update.toolCallId);
    if (pending?.state !== 'pending') return;
    this.putQuestion({
      ...pending,
      title: late.title,
      ...(late.detail !== undefined ? { detail: late.detail } : {}),
      ...(late.options.length > 0 ? { options: late.options } : {}),
      ...(this.deps.answerableQuestions ? { questions: late.questions, askedAt: at } : {}),
    });
  }

  private closeQuestion(update: Extract<NormalizedEvent, { kind: 'tool_update' }>, at: number): void {
    const existing = this.questionMap.get(update.toolCallId);
    if (!existing || existing.state !== 'pending' || (update.status !== 'completed' && update.status !== 'failed')) return;
    // 能代答的提问记下「选择器关了」;有人答了的是在别处答的,没答的才是「这条已经不需要回答了」。
    this.putQuestion({
      ...existing,
      ...(existing.questions ? { resultRecorded: true } : {}),
      state: questionAnswered(this.questionToolName(update.toolCallId), update) ? 'resolved' : 'cancelled',
      optionId: null,
      resolvedBy: null,
      resolvedAt: at,
    });
  }

  private putQuestion(settlement: Settlement): void {
    this.questionMap.set(settlement.itemId, settlement);
    this.changedQuestions.add(settlement.itemId);
  }

  /** 问这一问的工具:记录里那条工具项的名字。 */
  private questionToolName(toolCallId: string): string | null {
    const turns = [...this.parser.history, ...(this.parser.activeTurn ? [this.parser.activeTurn] : [])];
    for (let index = turns.length - 1; index >= 0; index -= 1) {
      const name = toolNameIn(turns[index]!.items, toolCallId);
      if (name !== null) return name;
    }
    return null;
  }

  // ─── actions and pictures ────────────────────────────────────────────────

  /** A settled turn is not walked again: the ids its actions had are forgotten with it. */
  private recordTurnActions(at: number): void {
    const turn = this.parser.activeTurn;
    if ((turn?.id ?? null) !== this.seenTurn) {
      this.seenTurn = turn?.id ?? null;
      this.recentSeen = new Set();
    }
    this.recordRecentActions(turn?.items ?? [], at, this.recentSeen);
  }

  private recordRecentActions(items: readonly TranscriptItem[], at: number, seen: Set<string>): void {
    forEachAction(items, (item, name) => {
      if (seen.has(item.id)) return;
      seen.add(item.id);
      this.recent.set(item.id, { id: item.id, name, at });
    });
  }

  /** A subagent's call is an action of this session, as it was when it sat inside the launching turn. */
  private recordSubagentActions(at: number): void {
    for (const agent of this.parser.agents) {
      for (const step of agent.steps ?? []) if (step.kind !== 'tool-group') this.recordRecentActions([step], step.at ?? at, this.agentSeen);
    }
  }

  /** Recent actions are kept to the newest a snapshot can show (the last one among them): after every batch, store or none. */
  private pruneActions(): void {
    if (this.recent.size <= RECENT_ACTION_MAX_ENTRIES) return;
    const latest = [...this.recent.values()].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
    const keep = new Set(latest.slice(-RECENT_ACTION_MAX_ENTRIES).map((one) => one.id));
    for (const id of this.recent.keys()) if (!keep.has(id)) this.recent.delete(id);
  }

  /**
   * The parser's state for the checkpoint: settled turns' tool pictures left in the record where each one's place is
   * known (only `imageRefs` kept), the places beside. The turn in progress keeps its pictures: it is still folded on them.
   */
  private parserForCheckpoint(): { parser: ParserState; images: Array<[string, RecordImageRef[]]> } {
    const state = this.parser.snapshotState();
    const images: Array<[string, RecordImageRef[]]> = [];
    const committed = state.transcript.committed.map((turn) => {
      const items = this.visitImages(turn.items, true, images);
      return items ? { ...turn, items } : turn;
    });
    if (state.transcript.active) this.visitImages(state.transcript.active.items, false, images);
    return { parser: { ...state, transcript: { ...state.transcript, committed } }, images };
  }

  /** A journal turn's tool pictures left in the journal where their places are known: only `imageRefs` kept, read when shown. */
  private picturesLeft(turn: TranscriptTurn, origins: ReadonlyMap<string, RecordImageRef>): TranscriptTurn {
    const images: Array<[string, RecordImageRef[]]> = [];
    const items = this.visitImages(turn.items, true, images, origins);
    for (const [id, refs] of images) this.journalImages.set(id, refs.map(({ path: _path, ...place }) => place));
    return items ? { ...turn, items } : turn;
  }

  /** Where an item's pictures were left: in the record, or in the journal as it is now. */
  private placesOf(itemId: string): readonly RecordImageRef[] | undefined {
    const recorded = this.archivedImages.get(itemId);
    if (recorded) return recorded;
    const places = this.journalImages.get(itemId);
    const path = this.journalPath;
    return places && path !== null ? places.map((place) => ({ ...place, path })) : undefined;
  }

  private leaveImages(turns: readonly StoredTurn[], origins: ReadonlyMap<string, RecordImageRef>): TimelineSegment {
    const images: Array<[string, RecordImageRef[]]> = [];
    const left = turns.map((one) => {
      const items = this.visitImages(one.turn.items, true, images, origins);
      return items ? { ...one, turn: { ...one.turn, items } } : one;
    });
    for (const [id] of images) { this.archivedImages.delete(id); this.journalImages.delete(id); }
    return { turns: left, images };
  }

  private visitImages(items: readonly TranscriptItem[], strip: boolean, images: Array<[string, RecordImageRef[]]>,
    origins: ReadonlyMap<string, RecordImageRef> = this.imageOrigins): TranscriptItem[] | null {
    let changed = false;
    const next: TranscriptItem[] = [];
    for (const item of items) {
      const node = item as unknown as { id: string; images?: ToolImage[]; imageRefs?: ToolImageRef[]; children?: TranscriptItem[] };
      let out = item;
      const shown = node.images;
      if (shown?.length) {
        const refs = shown.map((image, index) => [origins.get(image.data), this.placesOf(node.id)?.[index]]
          .find((ref) => ref !== undefined && sameImage(ref, image.data)));
        if (refs.every((ref): ref is RecordImageRef => ref !== undefined)) {
          images.push([node.id, refs]);
          if (strip) {
            const { images: _images, ...rest } = node;
            out = { ...rest, imageRefs: shown.map(({ mimeType, data }) => ({ mimeType, chars: data.length })) } as unknown as TranscriptItem;
          }
        }
      } else if (node.imageRefs?.length) {
        const refs = this.placesOf(node.id);
        if (refs) images.push([node.id, [...refs]]);
      }
      const children = node.children ? this.visitImages(node.children, strip, images, origins) : null;
      if (children) out = { ...out, children } as TranscriptItem;
      if (out !== item) changed = true;
      next.push(out);
    }
    return changed ? next : null;
  }

  private async pictureOf(item: TranscriptItem, index: number, place: RecordImageRef | undefined): Promise<ToolImage | null> {
    const inline = 'images' in item ? item.images?.[index] : undefined;
    if (inline) return inline.data.length <= 8 * 1024 * 1024 ? inline : null;
    const image = 'imageRefs' in item ? item.imageRefs?.[index] : undefined;
    if (!image || !place) return null;
    const data = await this.deps.readRecordImage?.(place);
    return data == null ? null : { mimeType: image.mimeType, data };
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

export const PENDING_RESOLUTION = { state: 'pending', optionId: null, resolvedBy: null, resolvedAt: null } as const;

export function toolNameIn(items: readonly TranscriptItem[], toolCallId: string): string | null {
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
    const detail = boundary.detail && redactSecrets(boundary.detail);
    const said = boundary.detail ? upstreamSaid(boundary.detail, boundary.status ? { statusCode: boundary.status } : undefined) : undefined;
    return { kind: 'error', reason: 'prompt_failed', ...(detail ? { detail } : {}), ...(said ? { said } : {}), ...(isReplyCut(boundary.detail) ? { replyCut: true } : {}) };
  }
  return { kind: 'done', reason: boundary.stopReason ?? 'end_turn' };
}

export function findItem(items: readonly TranscriptItem[], match: string | ((item: TranscriptItem) => boolean)): TranscriptItem | undefined {
  for (const item of items) {
    if (typeof match === 'string' ? item.id === match : match(item)) return item;
    if (item.kind === 'tool-group') {
      const child = findItem(item.children, match);
      if (child) return child;
    }
  }
}

/** A committed turn's pictures' places in its journal line (`locateImages`), by picture, as the record's are kept. */
function keepCommittedOrigins(into: Map<string, RecordImageRef>, turn: TranscriptTurn, origins: RecordEntry['imageOrigins']): void {
  if (!origins) return;
  let index = 0;
  forEachImage([turn], (data) => {
    const origin = origins[index++];
    if (origin) into.set(data, origin);
  });
}

/** The person's messages a turn shows, as the host drew them (`SaidInput.native` false); each message is read once. */
const shownEchoes = (kept: WeakMap<TranscriptItem, InputEcho>) => (turn: TranscriptTurn): SaidInput[] => userMessages(turn).map((item) => {
  let echo = kept.get(item);
  if (!echo) kept.set(item, echo = inputEcho({ id: item.id, text: item.text, clientMessageId: clientMessageIdOf(item) }));
  return { ...echo, turn: turn.id, native: false };
});

/** Those of `lists` that hold anything. */
function filled<T extends Record<string, readonly unknown[]>>(lists: T): Partial<T> {
  return Object.fromEntries(Object.entries(lists).filter(([, list]) => list.length > 0)) as Partial<T>;
}

/** A segment not built: its store failed, or its generation was replaced (`writeSegment`). */
class SegmentDropped extends Error {}

function hasRunningItem(items: readonly TranscriptItem[]): boolean {
  return items.some((item) => {
    const node = item as unknown as { status?: string; agentStatus?: string; children?: TranscriptItem[] };
    return node.status === 'running' || node.agentStatus === 'running' || (node.children ? hasRunningItem(node.children) : false);
  });
}

/**
 * A turn at its place (`seq`) in the timeline: the same copy while it stays there, so a reader diffing turns sees it
 * unchanged. Copies are kept by the turn they were made of, and go with it.
 */
export function placing(): (turn: TranscriptTurn, seq: number) => TranscriptTurn {
  const placed = new WeakMap<TranscriptTurn, TranscriptTurn>();
  return (turn, seq) => {
    if (turn.seq === seq) return turn;
    const cached = placed.get(turn);
    if (cached?.seq === seq) return cached;
    const next = { ...turn, seq };
    placed.set(turn, next);
    return next;
  };
}

/** A stored turn as its record gave it, for a later line of it (`replaceStored`): without what that line holds itself. */
function recordPart(stored: TranscriptTurn, line: TranscriptTurn): TranscriptTurn {
  const whole = new Set<string>();
  const learn = (items: readonly TranscriptItem[]): void => {
    for (const item of items) {
      if (item.kind === 'tool-group') learn(item.children as TranscriptItem[]);
      else if ('toolCallId' in item && typeof item.toolCallId === 'string' && !(item as { _meta?: Record<string, unknown> })._meta?.[REF_META]) whole.add(`${item.kind}:${item.toolCallId}`);
    }
  };
  learn(line.items);
  const kept = (items: readonly TranscriptItem[]): TranscriptItem[] => items.flatMap((item) => {
    if (item.kind === 'tool-group') return [{ ...item, children: kept(item.children as TranscriptItem[]) } as TranscriptItem];
    return 'toolCallId' in item && typeof item.toolCallId === 'string' && whole.has(`${item.kind}:${item.toolCallId}`) ? [] : [item];
  });
  const { terminals: _terminals, ...rest } = stored;
  return { ...rest, items: kept(stored.items) };
}
