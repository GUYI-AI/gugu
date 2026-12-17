import { createReadStream } from 'node:fs';
import { open, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import {
  createSessionRecordSource,
  emptyRecordSource,
  FOLD_CHECKPOINT_VERSION,
  journalV2Name,
  readRecordImage,
  TurnFold,
  type FoldCheckpoint,
  type FoldSegment,
  type JournalSegment,
  type ReadBounds,
  type RecordLineageNode,
  type SessionRecordLocator,
  type SessionRecordSource,
  type TurnFoldDeps,
} from '@gugu/session-core/session-record';
import type { HostTurnEnd } from '@gugu/session-core/session-record/host-turn-end';
import { publishCheckpoint, withCheckpointWrite } from './checkpoint-write';
import { createTurnStore, keepTurnGeneration } from './turn-store';
import { placed, type RecordPlace } from './record-place';

export type FoldRequest = {
  /** The agent's record, named by the session's row; null: it has none gugu reads, or its journal names it (`place`). */
  locator: SessionRecordLocator | null;
  /** An ACP session: where its harness keeps records; the journal's `source` lines name its own (`journalRecords`). */
  place?: RecordPlace;
  /** Gugu's journal of the session (`session-journal.ts`), folded with the record. */
  journal: SessionRecordLocator | null;
  parentLineage?: readonly RecordLineageNode[];
  sessionId: string;
  answerableQuestions?: boolean;
  /** An ACP session: its journal is its turns, its record (written later, or never) fills them in. */
  journalPrimary?: boolean;
  /** The host's PTY engine ends when asked (`pty-turn-ends.ts`); a live fold is told when they change. */
  hostEnds?: readonly HostTurnEnd[];
  /** The checkpoint file: read before the fold, written as it goes. */
  checkpoint: string;
  /** The session's turn store (`turn-store.ts`): the turns the checkpoint does not hold. */
  turns: string;
  /** The journal read with this converted history in place of the one its v2 file goes on from (`journal-convert.ts`). */
  journalBase?: string;
  /** The journal read for one of the session's records only (`journalSegments`). */
  journalSegment?: JournalSegment;
};

/** The host's prompt receipts of the session (`native-prompt-receipt-keys.ts`), as the fold names turns by them. */
export type Receipts = Pick<TurnFoldDeps, 'hostPrompts' | 'promptTurns'>;

export type OpenedFold = {
  fold: TurnFold;
  /**
   * Writes the fold's checkpoint, unless it says what the one on disk says. Resolves with why none could be written
   * now (`TurnFold.checkpoint`), or null.
   */
  write(): Promise<string | null>;
};

/** A session's two sources, opened anew each time the fold reads them from the start. */
function foldSources(request: FoldRequest, live: boolean, readBounds?: ReadBounds): () => { source: SessionRecordSource; journal: SessionRecordSource | null } {
  const own = request.locator ?? request.journal;
  if (!own) throw new Error(`session ${request.sessionId}: neither a record nor a journal to read`);
  // A fold that is not live reads once and lets go: its readers start no poll or watch after their read.
  const reading = { ...(live ? {} : { tailDriver: 'external' as const }), ...(readBounds ? { readBounds } : {}) };
  return () => ({
    source: request.locator ? createSessionRecordSource(request.locator, { parentLineage: request.parentLineage, ...reading }) : emptyRecordSource(own),
    // The host that writes the journal says when it did (`onJournalWritten`): the fold reads it on when asked to catch up.
    journal: request.journal ? createSessionRecordSource(request.journal, { tailDriver: 'external', ...(request.journalBase ? { journalBase: request.journalBase } : {}),
      ...(request.journalSegment ? { journalSegment: request.journalSegment } : {}), ...(readBounds ? { readBounds } : {}) }) : null,
  });
}

/**
 * @@@fold-off-main - a session's fold (@@@one-fold: its record and journal, merged, settled turns in its store) runs
 * in the fold process: folding a long record is seconds of reducer work (a 277 MB Claude record: 5 s), and on the main
 * thread every viewer, tunnel and inbox waits behind it. It starts from the last checkpoint and reads only what either
 * source grew since. `live`: it follows what is written next, for a session open on the main thread
 * (`fold-worker.ts`); else it reads to now and stops, for the index. This thread is the only writer of the checkpoint.
 */
export async function openFold(request: FoldRequest, options: {
  live: boolean;
  receipts?: Receipts;
  hostEnds?: () => readonly HostTurnEnd[];
  started?: (fileBytes: number | null, at: number) => void;
  warn?: (message: string) => void;
  onError?: (error: unknown) => void;
  journalResolved?: TurnFoldDeps['journalResolved'];
  /** Both sources read only as far as these bounds say (`ReadBounds`): for folds compared with each other. */
  readBounds?: ReadBounds;
}): Promise<OpenedFold> {
  const startedAt = Date.now();
  // A checkpoint that was there and not gone on from: this open reads both sources from the start, and says when it is done.
  let notResumed = false;
  const checkpoint = await readCheckpoint(request.checkpoint, (message) => { notResumed = true; options.warn?.(message); });
  // @@@record-segments - the journal names each record the session's turns refer into (its `source` lines). A fold reads
  // one of them, after the earlier ones' turns, already stored: each earlier one is folded whole once, here, and a later
  // one's turn ends the one read (`nextRecord`). None is read again; a checkpoint says which one it was reading.
  const store = createTurnStore(request.turns);
  const own = request;
  let segment: FoldSegment | undefined = checkpoint?.segment;
  if (!checkpoint) {
    const records = await journalRecords(request);
    let base: FoldSegment['base'] = null;
    for (const index of records.keys()) {
      if (index === records.length - 1) break;
      const one = segmentOf(records, index);
      const past = foldSources(segmentRequest(request, one, records[index + 1]!.at), false, options.readBounds);
      const { source, journal } = past();
      const fold = new TurnFold(source, { sessionId: request.sessionId, journal, turnStore: store, reopen: past, readRecordImage, ...options.receipts,
        segment: { ...one, base },
        ...(request.journalPrimary && request.journal ? { journalPrimary: true } : {}) });
      try { await fold.begin(); base = await fold.close(); } finally { fold.dispose(); }
    }
    if (records.length > 0) segment = { ...segmentOf(records, records.length - 1), base };
  }
  if (segment) request = segmentRequest(request, segment, null);
  let sources = foldSources(request, options.live, options.readBounds);
  let switching: Promise<void> | null = null;
  const onNextRecord = () => {
    switching ??= (async () => {
      const reading = fold.segmentSrc ?? -1;
      const records = await journalRecords(own);
      for (const index of records.keys()) {
        if (records[index]!.seq <= reading) continue;
        const one = segmentOf(records, index);
        sources = foldSources(segmentRequest(own, one, null), options.live, options.readBounds);
        await fold.nextRecord(one, sources());
      }
    })().catch((error: unknown) => { failure ??= told(error); options.onError?.(error); }).finally(() => { switching = null; });
  };

  // @@@failure-as-text - the first failure, as it is said: its message and stack, as text. An error object keeps alive
  // what the frames of its stack held (a whole fold's turns) for as long as this fold is open.
  let failure: string | null = null;
  const { source, journal } = sources();
  const hostEnds = options.hostEnds ?? (request.hostEnds ? () => request.hostEnds! : undefined);
  const fold = new TurnFold(source, {
    sessionId: request.sessionId,
    journal,
    checkpoint,
    ...(segment ? { segment } : {}),
    ...(own.place ? { onNextRecord } : {}),
    turnStore: store,
    reopen: () => sources(),
    readRecordImage,
    onError: (error) => { failure ??= told(error); options.onError?.(error); },
    ...(hostEnds ? { hostTurnEnds: hostEnds } : {}),
    ...options.receipts,
    ...(request.answerableQuestions ? { answerableQuestions: true } : {}),
    ...(request.journalPrimary && request.journal ? { journalPrimary: true } : {}),
    ...(options.journalResolved ? { journalResolved: options.journalResolved } : {}),
  });
  try { await fold.begin(); } catch (error) { fold.dispose(); throw error; }
  const readMs = Date.now() - startedAt;
  // Asked once the source has found its record: before that, naming the file means searching the roots for it.
  const fileBytes = async () => {
    const path = await source.recordPath?.().catch(() => null);
    return path ? await stat(path).then(info => info.size, () => null) : null;
  };
  if (options.started) options.started(await fileBytes(), startedAt);
  // A fold goes on from the checkpoint in that checkpoint's generation of stored turns; any other generation means it
  // could not, and read both sources whole. Say so: a checkpoint nothing goes on from makes every open read everything.
  if (checkpoint && fold.generation !== checkpoint.stored.generation) {
    notResumed = true;
    failure ??= fold.notResumed === null ? null : told(fold.notResumed);
    options.warn?.(`checkpoint not resumed, the record was read whole: generation ${checkpoint.stored.generation}`
      + ` (${checkpoint.stored.count} stored turns)${failure ? `: ${failure}` : ''}`);
  }
  // A record looked for and not found: the fold went on from the journal alone, which is all it shows. Said as it is.
  if (fold.recordAbsentFrom !== null) options.warn?.(`record not found, folded from the journal alone: looked in ${fold.recordAbsentFrom}`);
  // @@@read-from-start-done - the end of the read a "checkpoint not resumed" began, said at the same level: how long it
  // took and how much it read. The record file's size is what is on disk now; the characters are what both sources gave.
  if (notResumed) {
    options.warn?.(`read from the start in ${readMs} ms: ${fold.readChars} characters of the record and journal,`
      + ` record file ${String(await fileBytes())} bytes`);
  }
  let written = checkpoint && fold.generation === checkpoint.stored.generation ? said(checkpoint) : null;
  let writing: Promise<string | null> = Promise.resolve(null);
  const write = () => writing = writing.then(() => withCheckpointWrite(request.checkpoint, async () => {
    const next = await fold.checkpointOrWithheld();
    if ('withheld' in next) return next.withheld;
    if (said(next) === written) return null;
    await publishCheckpoint(request.checkpoint, next);
    await keepTurnGeneration(request.turns, next.stored.generation);
    written = said(next);
    return null;
  }));
  return { fold, write };
}

type JournalRecord = { seq: number; at: number | null; providerSessionId: string; path?: string };

/**
 * The records the journal names (its `source` lines; a seq's last line holds its path), in their order. Read only when
 * a fold starts with no checkpoint, or a later record's turn is read: one scan of the journal.
 */
async function journalRecords(request: FoldRequest): Promise<JournalRecord[]> {
  if (!request.journal || !request.place) return [];
  const named = new Map<number, JournalRecord>();
  const file = join(request.journal.roots[0]!, journalV2Name(request.journal.providerSessionId));
  try {
    for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
      if (!line.startsWith('{"k":"source"')) continue;
      const one = JSON.parse(line) as JournalRecord;
      named.set(one.seq, one);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  return [...named.values()].sort((a, b) => a.seq - b.seq);
}

/**
 * The `index`th record the journal names, as a fold reads it. The first one's part of the journal has no start: a turn
 * that ran before any record was named (before the session had its id) is its.
 */
function segmentOf(records: readonly JournalRecord[], index: number): Omit<FoldSegment, 'base'> {
  const record = records[index]!;
  return { src: record.seq, from: index === 0 ? null : record.at, providerSessionId: record.providerSessionId, ...(record.path ? { recordPath: record.path } : {}) };
}

/** The request for one of the records the journal names: it, and its part of the journal (`JournalSegment`) until `until`. */
function segmentRequest(request: FoldRequest, segment: Omit<FoldSegment, 'base'>, until: number | null): FoldRequest {
  return {
    ...request,
    locator: placed(request.place!, segment.providerSessionId, segment.recordPath),
    journalSegment: { src: segment.src, from: segment.from, until },
  };
}

/** An error as it is said, stack and all (@@@failure-as-text). */
function told(error: unknown): string {
  return error instanceof Error ? error.stack ?? `${error.name}: ${error.message}` : String(error);
}

/** Where a checkpoint has read both sources to, and what it stored: two that say the same hold the same. */
function said(checkpoint: FoldCheckpoint): string {
  return JSON.stringify([checkpoint.resume, checkpoint.journalResume, checkpoint.stored.generation, checkpoint.stored.count]);
}

/**
 * The checkpoint, or null when there is none. One that does not parse, or that another version wrote, is removed, and
 * the fold reads both sources whole.
 */
export async function readCheckpoint(file: string, warn?: (message: string) => void): Promise<FoldCheckpoint | null> {
  let raw: string;
  try {
    // One positional read of the size it has now: a checkpoint is written whole by rename, never appended.
    const handle = await open(file, 'r');
    try {
      const { size } = await handle.stat();
      const { bytesRead, buffer } = await handle.read(Buffer.allocUnsafe(size), 0, size, 0);
      if (bytesRead !== size) throw new Error(`checkpoint read ${bytesRead} of ${size} bytes`);
      raw = buffer.toString('utf8');
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  // A journal rewrite left this marker. Only the next complete fold replaces it.
  if (raw === 'null') {
    warn?.('checkpoint not resumed, journal rewritten: reading from the start');
    return null;
  }
  let version: unknown = null;
  try {
    const parsed = JSON.parse(raw) as FoldCheckpoint;
    if (parsed && typeof parsed === 'object' && parsed.version === FOLD_CHECKPOINT_VERSION) return parsed;
    if (parsed && typeof parsed === 'object') version = parsed.version;
  } catch { /* removed below */ }
  // After an upgrade every session folds once from the start: said, never silently.
  warn?.(version === null ? 'checkpoint not resumed, it does not parse: reading from the start'
    : `checkpoint not resumed, written by version ${String(version)} (this build reads ${FOLD_CHECKPOINT_VERSION}): reading from the start`);
  await rm(file, { force: true });
  return null;
}
