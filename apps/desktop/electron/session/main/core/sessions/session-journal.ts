import { createHash, randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { appendFile, mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readAllLines } from '@gugu/core/local/jsonl.mjs';
import { markHistoryReverted, type TranscriptTurn } from '@gugu/session-core/acp';
import type { JournalLine, SessionRecordLocator } from '@gugu/session-core/session-record';
import { eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { sessionDataDir } from '@main/db/session-data-dir';
import { timelineArchiveFile } from '../session-timeline/archive-store';
import { publishCheckpoint, withCheckpointWrite } from '../session-timeline/checkpoint-write';
import { sessionRecordHarnessForProvider } from '../session-timeline/locate';
import { keepNativePromptReceipts } from './native-prompt-receipts';
import { keyedSerialQueue } from './keyed-serial-queue';
import { sessionWasPermanentlyDeleted } from './session-tombstones';
import { log } from '@main/lib/logger';
import { SESSION_JOURNAL_DIR } from '../../../../../shared/session-layout';

/**
 * Gugu's journal of each session (`@gugu/session-core` `sources/gugu-journal.ts` reads it): every turn its runtime
 * committed, as the host drew it, one whole turn per line (`recorded`: its agent keeps a record of it too), and the
 * turns gugu adds to any session (an agent's notification to its owner).
 * A line is `{ id, at, turn }`; a later line with the same id is that turn again, changed (a late tail, a revision),
 * and takes its place.
 *
 * Writes for one session run in order. A replacement invalidates the checkpoint before the rename, so both
 * live readers and readers reopening the session start over. Recommitting an unchanged turn writes nothing.
 */
const DIRECTORY = SESSION_JOURNAL_DIR;

function root(): string {
  return join(sessionDataDir(), DIRECTORY);
}

function fileOf(sessionId: string): string {
  // A session id goes into a file name.
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) throw new Error(`not a session id: ${sessionId}`);
  return join(root(), `${sessionId}.jsonl`);
}

/**
 * 永久删除(已归档 → 永久删除)删掉这条会话的咕咕日志和它留下的运行中副本;没有就算了。在这条会话的队列里跑:排在它前面的写
 * 先写完再删;排在它后面的写见到墓碑就不写(`@@@journal-closed`)。
 */
export function dropJournal(sessionId: string): Promise<void> {
  return queued(sessionId, async () => {
    lastLines.delete(fileOf(sessionId));
    await rm(fileOf(sessionId), { force: true });
    const names = await readdir(join(root(), RUNNING)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [] as string[];
      throw error;
    });
    for (const name of names) if (sessionOfCopy(name) === sessionId) await rm(join(root(), RUNNING, name), { force: true });
  });
}

/**
 * @@@journal-closed - A permanently deleted session's journal is never written again: a commit or running copy that
 * arrives late, a copy left by a dead worker, a restart's history. Every writer below asks this first.
 */
function journalClosed(sessionId: string): boolean {
  return sessionWasPermanentlyDeleted(sessionId);
}

export function journalLocator(sessionId: string): SessionRecordLocator {
  return { harness: 'gugu', providerSessionId: sessionId, roots: [root()] };
}

/** The line id of a turn: the runtime's turn id and when it started (runtime ids restart with the runtime). */
export function journalLineId(turn: Pick<TranscriptTurn, 'id' | 'startedAt'>): string {
  return `${turn.id}@${turn.startedAt ?? 0}`;
}

const serial = keyedSerialQueue();
const writtenListeners = new Set<(sessionId: string) => void>();

/** Every change to a session's journal goes through here, and its readers are told once it is on disk. */
function queued<T>(sessionId: string, change: () => Promise<T>): Promise<T> {
  return serial(sessionId, change).finally(() => { for (const listener of writtenListeners) listener(sessionId); });
}

/** Told the session whose journal changed: what drives an open journal's reads (it is opened with no poll of its own). */
export function onJournalWritten(listener: (sessionId: string) => void): () => void {
  writtenListeners.add(listener);
  return () => writtenListeners.delete(listener);
}

/** The journal exists (empty if nothing was written yet), so a reader can tail it from the start. */
export function ensureJournal(sessionId: string): Promise<void> {
  return queued(sessionId, () => createJournalFile(sessionId));
}

/** Inside the session's queue (a delete's `dropJournal` is in it too): the empty journal, unless the session was deleted. */
async function createJournalFile(sessionId: string): Promise<void> {
  if (journalClosed(sessionId)) return;
  await mkdir(root(), { recursive: true });
  await (await open(fileOf(sessionId), 'a')).close();
}

export function journalHasTurns(sessionId: string): boolean {
  try { return statSync(fileOf(sessionId)).size > 0; } catch { return false; }
}

function lineOf(turn: TranscriptTurn, recorded: boolean): JournalLine {
  return { id: journalLineId(turn), at: turn.startedAt ?? Date.now(), turn, ...(recorded ? { recorded: true as const } : {}) };
}

export function appendJournalTurn(sessionId: string, turn: TranscriptTurn, recorded = false): Promise<void> {
  return queued(sessionId, () => appendLine(sessionId, lineOf(turn, recorded)));
}

/**
 * The digest of the last line of each id in each journal file, read from the file the first time the session writes
 * and kept as it writes; a rewrite forgets it. A line starts with its id (`{"id":…`), so reading it hashes each line
 * and parses only that id.
 */
const lastLines = new Map<string, Map<string, string>>();
const digest = (text: string) => createHash('sha1').update(text).digest('hex');

const idOf = (raw: string): string => {
  const id = /^\{"id":("(?:[^"\\]|\\.)*")/.exec(raw)?.[1];
  return id === undefined ? (JSON.parse(raw) as JournalLine).id : (JSON.parse(id) as string);
};

async function lastLinesOf(sessionId: string): Promise<Map<string, string>> {
  const known = lastLines.get(fileOf(sessionId));
  if (known) return known;
  const lines = new Map<string, string>();
  await eachLine(sessionId, (raw) => lines.set(idOf(raw), digest(raw)));
  lastLines.set(fileOf(sessionId), lines);
  return lines;
}

/** Inside the session's queue: appends `line`, unless the journal's last line of its id is the same line. */
async function appendLine(sessionId: string, line: JournalLine): Promise<void> {
  if (journalClosed(sessionId)) return;
  const known = await lastLinesOf(sessionId);
  const text = JSON.stringify(line);
  const hash = digest(text);
  if (known.get(line.id) === hash) return;
  await mkdir(root(), { recursive: true });
  await appendFile(fileOf(sessionId), `${text}\n`, 'utf8');
  known.set(line.id, hash);
}

/**
 * Each line of a session's journal, read as a stream: a journal written before a turn was kept once per change can
 * be larger than the longest string a read of the whole file may make.
 */
async function eachLine(sessionId: string, take: (raw: string) => void): Promise<void> {
  try {
    for await (const raw of readAllLines(fileOf(sessionId))) if (raw.trim()) take(raw);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
}

async function readLines(sessionId: string): Promise<Map<string, JournalLine>> {
  const lines = new Map<string, JournalLine>();
  await eachLine(sessionId, (raw) => {
    const line = JSON.parse(raw) as JournalLine;
    lines.set(line.id, line);
  });
  return lines;
}

/** Invalidate before rename. Even a crash between the two can then only cost a reread. */
async function replaceJournal(sessionId: string, tmp: string): Promise<void> {
  const file = fileOf(sessionId);
  const checkpoint = timelineArchiveFile(sessionId);
  await withCheckpointWrite(checkpoint, async () => {
    if (checkpoint) await publishCheckpoint(checkpoint, null);
    await rename(tmp, file);
    lastLines.delete(file);
  });
}

async function rewrite(sessionId: string, lines: Iterable<JournalLine>): Promise<void> {
  if (journalClosed(sessionId)) return;
  const tmp = `${fileOf(sessionId)}.${process.pid}.tmp`;
  await writeFile(tmp, [...lines].map((line) => `${JSON.stringify(line)}\n`).join(''), 'utf8');
  await replaceJournal(sessionId, tmp);
}

/** Keep the old timeline under its original turn IDs before the session row moves to a new engine record. */
export function keepHistoryAcrossRestart(sessionId: string, providerSessionId: string, pages: AsyncIterable<readonly TranscriptTurn[]>): Promise<void> {
  return queued(sessionId, async () => {
    if (journalClosed(sessionId)) return;
    await createJournalFile(sessionId);
    const file = fileOf(sessionId);
    const tmp = `${file}.restart.tmp`;
    const boundaryId = `restart@${providerSessionId}`;
    const output = await open(tmp, 'w');
    try {
      let hasTurns = false;
      let hasBoundary = false;
      try {
        for await (const turns of pages) {
          for (const turn of turns) {
            hasTurns = true;
            hasBoundary ||= turn.id === boundaryId;
            const line: JournalLine = { id: turn.id, at: turn.startedAt ?? 0, turn };
            await output.writeFile(JSON.stringify(line) + '\n');
          }
        }
        if (!hasTurns) return;
        if (!hasBoundary) {
          const at = Date.now();
          const turn: TranscriptTurn = { id: boundaryId, seq: 0, initiator: 'agent', startedAt: at, endedAt: at, outcome: { kind: 'done' },
            items: [{ kind: 'context-reset', id: `${boundaryId}:context-reset`, seq: 0, at, reason: 'The session continued in a new engine session.' }] };
          await output.writeFile(JSON.stringify({ id: boundaryId, at, turn } satisfies JournalLine) + '\n');
        }
      } finally {
        await output.close();
      }
      await replaceJournal(sessionId, tmp);
    } finally {
      await rm(tmp, { force: true });
    }
  });
}

/** The journal's turns, in order (the last line of each id). */
export async function journalTurns(sessionId: string): Promise<TranscriptTurn[]> {
  return [...(await readLines(sessionId)).values()].map((line) => line.turn);
}

/** The turn id a line id names (`journalLineId`; a line merged from the old turn table is named by the turn id alone). */
const turnIdOf = (lineId: string) => lineId.replace(/@\d+$/, '');

/**
 * The last line of each turn `wanted` takes (by its turn id), read as a stream: only those lines are parsed, so a
 * lookup in a long journal holds what it found, not the journal.
 */
export async function journalLinesOf(sessionId: string, wanted: (turnId: string) => boolean): Promise<Map<string, JournalLine>> {
  const lines = new Map<string, JournalLine>();
  await eachLine(sessionId, (raw) => {
    const id = idOf(raw);
    if (wanted(turnIdOf(id))) lines.set(id, JSON.parse(raw) as JournalLine);
  });
  return lines;
}

/** Owner notifications are journal turns under these ids (`owner-notifications.ts`). */
export const OWNER_NOTIFICATION_ID = 'owner-notify:';

/**
 * Where a resumed runtime numbers its turns from: past every runtime turn the journal names, its own turns and the
 * turns its owner notifications came from. A notification joins its turn by that id, so a new turn must not take it.
 */
export async function journalTurnIndexBase(sessionId: string): Promise<number> {
  let max = -1;
  const take = (id: string) => {
    const index = /:turn:(\d+)$/.exec(id)?.[1];
    if (index !== undefined) max = Math.max(max, Number(index));
  };
  await eachLine(sessionId, (raw) => {
    const id = turnIdOf(idOf(raw));
    take(id);
    if (!id.startsWith(OWNER_NOTIFICATION_ID)) return;
    for (const item of (JSON.parse(raw) as JournalLine).turn.items) {
      if (item.kind === 'message' && item.ownerNotification?.sourceTurnId) take(item.ownerNotification.sourceTurnId);
    }
  });
  return max + 1;
}

/**
 * A revert to the person's message `anchor`: that turn and every turn after it leave the journal, and the last turn
 * kept says how many went. No such message here: the session's turns are in its agent's record, which the revert cut
 * from `startedAt` (that turn's start) on; what the journal holds from then on goes too, the owner notifications sent in
 * those turns and how a turn the record lacks ended.
 */
export function revertJournal(sessionId: string, anchor: string, startedAt: number | null = null): Promise<void> {
  return queued(sessionId, async () => {
    const lines = [...(await readLines(sessionId)).values()];
    const from = lines.findIndex((line) => line.turn.items.some((item) => item.kind === 'message' && item.role === 'user' && item.revertAnchor === anchor));
    if (from < 0) {
      const kept = startedAt === null ? lines : lines.filter((line) => line.at < startedAt);
      if (kept.length < lines.length) await rewrite(sessionId, kept);
      return;
    }
    const kept = lines.slice(0, from);
    const removed = lines.slice(from).filter((line) => !line.recorded && line.turn.items.some((item) => item.kind === 'message' && item.role === 'user')).length;
    const last = kept.findLastIndex((line) => !line.recorded && !line.turn.items.some((item) => item.kind === 'message' && item.ownerNotification));
    if (last >= 0 && removed > 0) kept[last] = { ...kept[last]!, turn: markHistoryReverted(kept[last]!.turn, removed, Date.now()) };
    await rewrite(sessionId, kept);
  });
}

/**
 * Lines that only the old turn table holds, merged in: each goes in by its id once, in time order with what is
 * there. Running it again adds nothing.
 */
export function mergeIntoJournal(sessionId: string, incoming: readonly JournalLine[]): Promise<number> {
  return queued(sessionId, async () => {
    const lines = await readLines(sessionId);
    const fresh = incoming.filter((line) => !lines.has(line.id));
    if (fresh.length === 0) return 0;
    const merged = [...lines.values(), ...fresh].sort((a, b) => a.at - b.at);
    await mkdir(root(), { recursive: true });
    await rewrite(sessionId, merged);
    return fresh.length;
  });
}

/**
 * A turn the runtime committed, kept here as its host drew it: the journal is where what was drawn, and in which order,
 * is kept (what the agent wrote, the messages sent into the turn where they stood, gugu's own notices, an input the
 * agent keeps no record of, how the turn ended). An agent's record of the same turn (`recorded`) is read beside it, for
 * what only the record holds (`foldJournal`). A replay is history the runtime read back, already here.
 */
export function journalCommittedTurn(event: { sessionId: string; providerId?: string; source: string; turn: TranscriptTurn }): Promise<void> {
  if (event.source === 'replay') return Promise.resolve();
  const { sessionId, turn } = event;
  return queued(sessionId, async () => {
    const provider = event.providerId ?? db.select({ provider: sessions.provider }).from(sessions).where(eq(sessions.id, sessionId)).get()?.provider;
    await appendLine(sessionId, committedLine(turn, provider));
    await rm(runningFileOf(sessionId, turn), { force: true });
  });
}

function committedLine(turn: TranscriptTurn, provider?: string | null): JournalLine {
  // The journal is the turn as drawn, its terminals too (@@@one-fold: an ACP session's turns are the journal's; the
  // record only fills in what the journal lacks). A terminal ending after its turn is a revision of the turn, a line.
  return lineOf(turn, sessionRecordHarnessForProvider(provider) !== null);
}

/**
 * @@@running-turn-copy - A late commit or revision may arrive after another turn has already written its copy.
 * Key both the atomic replacement and its removal by the same turn identity as the journal. A failed append leaves
 * that turn's last good copy recoverable even as the next turn streams.
 */
const RUNNING = 'running';
let generation = randomUUID();

function runningFileOf(sessionId: string, turn: TranscriptTurn): string {
  fileOf(sessionId);
  return join(root(), RUNNING, `${sessionId}.${digest(journalLineId(turn))}.running`);
}

export function keepRunningTurn(sessionId: string, providerId: string, turn: TranscriptTurn): Promise<void> {
  const owner = generation;
  return queued(sessionId, async () => {
    if (journalClosed(sessionId)) return;
    const file = runningFileOf(sessionId, turn);
    await mkdir(join(root(), RUNNING), { recursive: true });
    await writeFile(`${file}.tmp`, JSON.stringify({ at: Date.now(), providerId, turn, owner }), 'utf8');
    await rename(`${file}.tmp`, file);
  });
}

/** Inside the session queue. A crash after the append but before removal must never change a stop to an error. */
async function recoverRunningTurn(sessionId: string, file: string): Promise<boolean> {
  const raw = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null; // An earlier queued commit removed it.
    throw error;
  });
  if (raw === null) return false;
  // A copy of a session deleted since: dropped before anything of it is kept again (receipts, the journal).
  if (journalClosed(sessionId)) {
    await rm(file, { force: true });
    return false;
  }
  const left = JSON.parse(raw) as { at: number; providerId: string; turn: TranscriptTurn; owner?: string };
  if (left.owner === generation) return false;
  const saved = (await lastLinesOf(sessionId)).has(journalLineId(left.turn));
  if (!saved) {
    const turn: TranscriptTurn = { ...left.turn, outcome: { kind: 'error', reason: 'process_closed' }, endedAt: left.at };
    keepNativePromptReceipts(sessionId, turn);
    await appendLine(sessionId, committedLine(turn, left.providerId));
  }
  await rm(file, { force: true });
  return !saved;
}

/** At boot or worker restart, recover only copies from before the sweep, including older <session>.json files. */
export async function commitLeftRunningTurns(): Promise<string[]> {
  generation = randomUUID();
  const dir = join(root(), RUNNING);
  const names = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [] as string[];
    throw error;
  });
  const committed: string[] = [];
  for (const name of names) {
    const sessionId = sessionOfCopy(name);
    if (!sessionId) continue;
    // One copy that cannot be committed (an I/O error) stays for the next sweep and is reported; the others still go.
    // ❌ One failure ending the sweep, leaving every later session's interrupted turn unsettled.
    try {
      if (await queued(sessionId, () => recoverRunningTurn(sessionId, join(dir, name)))) committed.push(sessionId);
    } catch (error) {
      log.error('sessionJournal: a running turn copy was not committed; kept for the next sweep', { sessionId, file: name, error: String(error) });
    }
  }
  return committed;
}

/** The session a running copy belongs to (`<session>.<turn digest>.running`, or an older `<session>.json`). */
function sessionOfCopy(name: string): string | undefined {
  return /^([A-Za-z0-9_-]{1,128})\.(?:json|[a-f0-9]{40}\.running)$/.exec(name)?.[1];
}
