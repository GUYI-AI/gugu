import { mkdir, open, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  createSessionRecordSource,
  createSessionTimeline,
  type RecordLineageNode,
  type SessionRecordLocator,
  TIMELINE_ARCHIVE_VERSION,
  type TimelineArchive,
} from '@gugu/session-core/session-record';
import type { GuguToolSpelling } from '@gugu/session-core/acp';
import { createTurnStore, keepTurnGeneration } from './turn-store';

export type FoldRequest = {
  locator: SessionRecordLocator;
  parentLineage?: readonly RecordLineageNode[];
  sessionId: string;
  answerableQuestions?: boolean;
  /** How Gugu's tools are spelled in this session (`toolSpellingFor`). */
  toolSpelling: GuguToolSpelling;
  /** The checkpoint file: read before the fold, written after it. */
  checkpoint: string;
  /** The session's turn store (`turn-store.ts`): the turns the checkpoint does not hold. */
  turns: string;
};

/** The fold thread's replies. An archive holds the resident turns only (@@@resident-turns), the rest are in the store. */
export type FoldReply =
  | { id: number; started: { fileBytes: number | null; at: number } }
  | { id: number; archive: TimelineArchive | null }
  | { id: number; error: { name: string; message: string } }
  | { id: number; warning: string };

/**
 * @@@fold-off-main - folding a long record is seconds of reducer work (a 277 MB Claude record: 5 s), and on the
 * main thread every viewer, tunnel and inbox waits behind it. So the fold runs on a worker thread: it starts from the
 * last checkpoint, reads only what the record grew since, and hands back the archive, which the main thread restores
 * in tens of milliseconds (`createSessionTimeline` with `archive`; 45 ms for that record). This thread is the only
 * writer of the checkpoint. `write` stores the archive as the next checkpoint; it is separate so the caller can hand
 * the archive over first.
 */
export async function foldRecord(request: FoldRequest, started?: (fileBytes: number | null, at: number) => void,
  warn?: (message: string) => void): Promise<{ archive: TimelineArchive | null; write(): Promise<void> }> {
  // Read once and let go: a fold follows nothing, so its readers start no poll or watch after their read.
  const source = createSessionRecordSource(request.locator, { parentLineage: request.parentLineage, tailDriver: 'external' });
  const startedAt = Date.now();
  const checkpoint = await readCheckpoint(request.checkpoint);
  let failure: unknown = null;
  const timeline = await createSessionTimeline(source, {
    sessionId: request.sessionId,
    archive: checkpoint,
    onError: (error) => { failure ??= error; },
    turnStore: createTurnStore(request.turns),
    ...(request.answerableQuestions ? { answerableQuestions: true } : {}),
    toolSpelling: request.toolSpelling,
  });
  if (started) {
    // Asked once the source has found its record: before that, naming the file means searching the roots for it.
    const path = await source.recordPath?.().catch(() => null);
    started(path ? await stat(path).then(info => info.size, () => null) : null, startedAt);
  }
  let archive: TimelineArchive | null;
  try {
    archive = await timeline.archive?.() ?? null;
  } finally {
    timeline.dispose();
  }
  // A fold goes on from the checkpoint in that checkpoint's generation of stored turns; any other generation means it
  // could not, and read the record whole. Say so: a checkpoint nothing goes on from makes every open read everything.
  const resumed = !!checkpoint && archive?.stored.generation === checkpoint.stored.generation;
  if (checkpoint && !resumed) {
    warn?.(`checkpoint not resumed, the record was read whole: version ${checkpoint.version}, generation ${checkpoint.stored.generation}`
      + ` (${checkpoint.stored.count} stored turns)${failure ? `: ${failure instanceof Error ? failure.message : String(failure)}` : ''}`);
  }
  const write = async () => {
    // Nothing new was read from where the checkpoint left off: the checkpoint on disk already says the same.
    if (!archive || (resumed && archive.sourceBytes === checkpoint?.sourceBytes)) return;
    await mkdir(dirname(request.checkpoint), { recursive: true });
    // Beside the target, so the rename is atomic.
    const tmp = `${request.checkpoint}.${process.pid}.fold.tmp`;
    await writeFile(tmp, JSON.stringify(archive), 'utf8');
    await rename(tmp, request.checkpoint);
    await keepTurnGeneration(request.turns, archive.stored.generation);
  };
  return { archive, write };
}

/**
 * The checkpoint, or null when there is none. One that does not parse, or that an earlier version wrote (its shape is
 * not this version's: one without `stored` predates the turn store), is removed, and the fold reads the whole record.
 */
async function readCheckpoint(file: string): Promise<TimelineArchive | null> {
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
  try {
    const parsed = JSON.parse(raw) as TimelineArchive;
    if (parsed && typeof parsed === 'object' && parsed.version === TIMELINE_ARCHIVE_VERSION) return parsed;
  } catch { /* removed below */ }
  await rm(file, { force: true });
  return null;
}
