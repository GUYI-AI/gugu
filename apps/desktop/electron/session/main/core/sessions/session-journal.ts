import { createHash, randomUUID } from 'node:crypto';
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { appendFile, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readAllLines } from '@gugu/core/local/jsonl.mjs';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import { JOURNAL_V2, decodeJournalTurn, encodeJournalTurn, journalV2Name, type JournalLine, type JournalV2Line, type SessionRecordLocator } from '@gugu/session-core/session-record';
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
 * Gugu's journal of each session (`@gugu/session-core` `sources/gugu-journal.ts` reads it, `journal-v2.ts` says its
 * lines): every turn its runtime committed, as the host drew it (`recorded`: its agent keeps a record of it too, and
 * each item the agent numbered is a reference into that record), and the turns gugu adds to any session (an agent's
 * notification to its owner). A later turn line with the same key is that turn again, changed (a late tail, a
 * revision, what the record turned out not to hold), and takes its place; a revert is a line too.
 *
 * The file (`<session>.v2.jsonl`) is only appended to: its head names the v1 file it goes on from, which is never
 * written again. Writes for one session run in order. A replacement (a restart's history) invalidates the checkpoint
 * before the rename, so both live readers and readers reopening the session start over. Recommitting an unchanged
 * turn in the same run writes nothing.
 */
const DIRECTORY = SESSION_JOURNAL_DIR;

function root(): string {
  return join(sessionDataDir(), DIRECTORY);
}

function checked(sessionId: string): string {
  // A session id goes into a file name.
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) throw new Error(`not a session id: ${sessionId}`);
  return sessionId;
}

function fileOf(sessionId: string): string {
  return join(root(), journalV2Name(checked(sessionId)));
}

/** The journal as written before v2, which a v2 file goes on from (`head.prefix`) and nothing writes again. */
function v1FileOf(sessionId: string): string {
  return join(root(), `${checked(sessionId)}.jsonl`);
}

/**
 * 永久删除(已归档 → 永久删除)删掉这条会话的咕咕日志和它留下的运行中副本;没有就算了。在这条会话的队列里跑:排在它前面的写
 * 先写完再删;排在它后面的写见到墓碑就不写(`@@@journal-closed`)。
 */
export function dropJournal(sessionId: string): Promise<void> {
  return queued(sessionId, async () => {
    written.delete(fileOf(sessionId));
    await rm(fileOf(sessionId), { force: true });
    await rm(v1FileOf(sessionId), { force: true });
    for (const dir of [RUNNING, HELD]) {
      for (const name of await namesIn(dir)) if (sessionOfCopy(name) === sessionId) await rm(join(root(), dir, name), { force: true });
    }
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

/**
 * Inside the session's queue (a delete's `dropJournal` is in it too): the journal with only its head, unless the
 * session was deleted or it is there. The head names the v1 file the session's history goes on from, and how long it
 * is: nothing writes that file again.
 */
async function createJournalFile(sessionId: string): Promise<void> {
  if (journalClosed(sessionId)) return;
  const file = fileOf(sessionId);
  if (await stat(file).then(() => true, () => false)) return;
  await mkdir(root(), { recursive: true });
  const v1 = await stat(v1FileOf(sessionId)).catch(() => null);
  const head: JournalV2Line = {
    k: 'head', v: JOURNAL_V2, journalId: randomUUID(), sessionId, createdAt: Date.now(),
    ...(v1 && v1.size > 0 ? { prefix: { v1: `${sessionId}.jsonl`, size: v1.size } } : {}),
  };
  const tmp = `${file}.${process.pid}.head.tmp`;
  await writeFile(tmp, `${JSON.stringify(head)}\n`, 'utf8');
  await rename(tmp, file);
}

/** Whether the session's journal holds a turn: its v1 file is not empty, or its v2 file holds more than its head. */
export function journalHasTurns(sessionId: string): boolean {
  try { if (statSync(v1FileOf(sessionId)).size > 0) return true; } catch { /* no v1 file */ }
  try { return statSync(fileOf(sessionId)).size > firstLineBytes(fileOf(sessionId)); } catch { return false; }
}

/** The bytes of a file's first line (its newline included); the whole file when it has none. */
function firstLineBytes(file: string): number {
  const fd = openSync(file, 'r');
  try {
    const bytes = Buffer.alloc(64 * 1024);
    const got = readSync(fd, bytes, 0, bytes.length, 0);
    const end = bytes.subarray(0, got).indexOf(10);
    return end < 0 ? got : end + 1;
  } finally {
    closeSync(fd);
  }
}

/**
 * A turn's line. Its agent keeps a record of it (`recorded`): what the agent numbered is a reference into that record
 * (`encodeJournalTurn`); `whole`: references written whole instead, what the record turned out not to hold.
 */
function lineOf(turn: TranscriptTurn, recorded: boolean, whole?: ReadonlySet<string>): Extract<JournalV2Line, { k: 'turn' }> {
  return { k: 'turn', key: journalLineId(turn), at: turn.startedAt ?? Date.now(), ...(recorded ? { recorded: true as const } : {}), turn: encodeJournalTurn(turn, recorded, whole) };
}

export function appendJournalTurn(sessionId: string, turn: TranscriptTurn, recorded = false): Promise<void> {
  return queued(sessionId, () => appendLine(sessionId, lineOf(turn, recorded)));
}

/**
 * The digest of the last line of each key this run wrote to each journal file: a commit of an unchanged turn writes
 * nothing. The journal is not read back for it: a turn written again after a restart is a line that replaces itself.
 */
const written = new Map<string, Map<string, string>>();
const digest = (text: string) => createHash('sha1').update(text).digest('hex');

/** Inside the session's queue: appends `line`, unless this run's last line of its key is the same line. */
async function appendLine(sessionId: string, line: JournalV2Line): Promise<void> {
  if (journalClosed(sessionId)) return;
  await createJournalFile(sessionId);
  const file = fileOf(sessionId);
  const text = JSON.stringify(line);
  const key = line.k === 'turn' ? line.key : null;
  let known = written.get(file);
  if (!known) written.set(file, known = new Map());
  const hash = digest(text);
  if (key !== null && known.get(key) === hash) return;
  await appendFile(file, `${text}\n`, 'utf8');
  if (key !== null) known.set(key, hash);
}

async function linesOf(file: string, take: (raw: string) => void): Promise<void> {
  try {
    for await (const raw of readAllLines(file)) if (raw.trim()) take(raw);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
}

/** A line's key as written first in it (`{"k":"turn","key":…` / v1 `{"id":…`), parsing only that. */
const v2Key = (raw: string): string | null => {
  const key = /^\{"k":"turn","key":("(?:[^"\\]|\\.)*")/.exec(raw)?.[1];
  if (key !== undefined) return JSON.parse(key) as string;
  const line = JSON.parse(raw) as JournalV2Line;
  return line.k === 'turn' ? line.key : null;
};
const v1Id = (raw: string): string => {
  const id = /^\{"id":("(?:[^"\\]|\\.)*")/.exec(raw)?.[1];
  return id === undefined ? (JSON.parse(raw) as JournalLine).id : (JSON.parse(id) as string);
};

/**
 * Each turn line of a session's journal, oldest first, read as a stream: the v1 file its v2 file goes on from (all of
 * it, nothing writing it since), then the v2 file's turn lines. `read` parses one, its references as their shells
 * (`decodeJournalTurn`). A journal written before a turn was kept once per change can be larger than the longest
 * string a read of the whole file may make.
 */
async function eachTurnLine(sessionId: string, take: (id: string, read: () => JournalLine) => void): Promise<void> {
  const v2 = fileOf(sessionId);
  const head = await headOf(v2);
  if (head === undefined || head?.prefix) await linesOf(v1FileOf(sessionId), (raw) => take(v1Id(raw), () => JSON.parse(raw) as JournalLine));
  if (head === undefined) return;
  await linesOf(v2, (raw) => {
    const key = v2Key(raw);
    if (key === null) return;
    take(key, () => {
      const line = JSON.parse(raw) as Extract<JournalV2Line, { k: 'turn' }>;
      return { id: line.key, at: line.at, turn: decodeJournalTurn(line.turn) ?? { ...line.turn, items: [] }, ...(line.recorded ? { recorded: true as const } : {}) };
    });
  });
}

/** A v2 file's head; null: its first line is none; undefined: there is no v2 file. */
async function headOf(file: string): Promise<Extract<JournalV2Line, { k: 'head' }> | null | undefined> {
  try {
    for await (const raw of readAllLines(file)) {
      const line = JSON.parse(raw) as JournalV2Line;
      return line.k === 'head' ? line : null;
    }
    return null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Invalidate before rename. Even a crash between the two can then only cost a reread. */
async function replaceJournal(sessionId: string, tmp: string): Promise<void> {
  const file = fileOf(sessionId);
  const checkpoint = timelineArchiveFile(sessionId);
  await withCheckpointWrite(checkpoint, async () => {
    if (checkpoint) await publishCheckpoint(checkpoint, null);
    await rename(tmp, file);
    written.delete(file);
  });
}

/**
 * Keep the old timeline under its original turn IDs before the session row moves to a new engine record. The old
 * record is no longer the session's, so its turns are kept whole, as drawn, in a journal of their own (a new head,
 * going on from nothing: they are all of the history), which replaces the one there.
 */
export function keepHistoryAcrossRestart(sessionId: string, providerSessionId: string, pages: AsyncIterable<readonly TranscriptTurn[]>): Promise<void> {
  return queued(sessionId, async () => {
    if (journalClosed(sessionId)) return;
    const file = fileOf(sessionId);
    const tmp = `${file}.restart.tmp`;
    const boundaryId = `restart@${providerSessionId}`;
    await mkdir(root(), { recursive: true });
    const output = await open(tmp, 'w');
    const write = (line: JournalV2Line) => output.writeFile(`${JSON.stringify(line)}\n`);
    try {
      let hasTurns = false;
      let hasBoundary = false;
      try {
        await write({ k: 'head', v: JOURNAL_V2, journalId: randomUUID(), sessionId, createdAt: Date.now() });
        for await (const turns of pages) {
          for (const turn of turns) {
            hasTurns = true;
            hasBoundary ||= turn.id === boundaryId;
            await write({ k: 'turn', key: turn.id, at: turn.startedAt ?? 0, turn: encodeJournalTurn(turn, false) });
          }
        }
        if (!hasTurns) return;
        if (!hasBoundary) {
          const at = Date.now();
          const turn: TranscriptTurn = { id: boundaryId, seq: 0, initiator: 'agent', startedAt: at, endedAt: at, outcome: { kind: 'done' },
            items: [{ kind: 'context-reset', id: `${boundaryId}:context-reset`, seq: 0, at, reason: 'The session continued in a new engine session.' }] };
          await write({ k: 'turn', key: boundaryId, at, turn: encodeJournalTurn(turn, false) });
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

/** The journal's turns, in order (the last line of each id), a reference as its item's shell (`decodeJournalTurn`). */
export async function journalTurns(sessionId: string): Promise<TranscriptTurn[]> {
  const lines = new Map<string, TranscriptTurn>();
  await eachTurnLine(sessionId, (id, read) => { lines.delete(id); lines.set(id, read().turn); });
  return [...lines.values()];
}

/** The turn id a line id names (`journalLineId`; a line merged from the old turn table is named by the turn id alone). */
const turnIdOf = (lineId: string) => lineId.replace(/@\d+$/, '');

/**
 * The last line of each turn `wanted` takes (by its turn id), read as a stream: only those lines are parsed, so a
 * lookup in a long journal holds what it found, not the journal.
 */
export async function journalLinesOf(sessionId: string, wanted: (turnId: string) => boolean): Promise<Map<string, JournalLine>> {
  const lines = new Map<string, JournalLine>();
  await eachTurnLine(sessionId, (id, read) => { if (wanted(turnIdOf(id))) lines.set(id, read()); });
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
  await eachTurnLine(sessionId, (lineId, read) => {
    const id = turnIdOf(lineId);
    take(id);
    if (!id.startsWith(OWNER_NOTIFICATION_ID)) return;
    for (const item of read().turn.items) {
      if (item.kind === 'message' && item.ownerNotification?.sourceTurnId) take(item.ownerNotification.sourceTurnId);
    }
  });
  return max + 1;
}

/**
 * A revert to the person's message `anchor`, said in a line: the fold takes that turn and every turn after it out,
 * and says on the last turn kept how many went. No such message in the journal: the session's turns are in its
 * agent's record, which the revert cut from `startedAt` (that turn's start) on, and what the journal holds from then
 * on goes too.
 */
export function revertJournal(sessionId: string, anchor: string, startedAt: number | null = null): Promise<void> {
  return queued(sessionId, () => appendLine(sessionId, { k: 'revert', anchor, startedAt, at: Date.now() }));
}

/**
 * Lines that only the old turn table holds, added: each goes in by its id once (the fold places a turn by when it
 * ran). Running it again adds nothing. Kept whole: no runtime drew them in this run, so there is nothing to fill in
 * what their record turns out not to hold.
 */
export function mergeIntoJournal(sessionId: string, incoming: readonly JournalLine[]): Promise<number> {
  return queued(sessionId, async () => {
    const there = new Set<string>();
    await eachTurnLine(sessionId, (id) => there.add(id));
    const fresh = incoming.filter((line) => !there.has(line.id));
    for (const line of fresh) {
      await appendLine(sessionId, { k: 'turn', key: line.id, at: line.at, ...(line.recorded ? { recorded: true as const } : {}), turn: encodeJournalTurn(line.turn, false) });
    }
    return fresh.length;
  });
}

/**
 * A turn the runtime committed, kept here as its host drew it: the journal is where what was drawn, and in which order,
 * is kept (what the agent wrote, the messages sent into the turn where they stood, gugu's own notices, an input the
 * agent keeps no record of, how the turn ended). An agent's record of the same turn (`recorded`) is read beside it,
 * for what the agent numbered (`resolveJournalTurn`) and what only the record holds (`foldJournal`); the turn as drawn
 * is held (`@@@held-turn-copy`) until the fold has read the record past it. A replay is history the runtime read back,
 * already here.
 */
export function journalCommittedTurn(event: { sessionId: string; providerId?: string; source: string; turn: TranscriptTurn }): Promise<void> {
  if (event.source === 'replay') return Promise.resolve();
  const { sessionId, turn } = event;
  return queued(sessionId, async () => {
    const provider = event.providerId ?? db.select({ provider: sessions.provider }).from(sessions).where(eq(sessions.id, sessionId)).get()?.provider;
    await commitTurn(sessionId, turn, provider ?? null);
    await rm(runningFileOf(sessionId, turn), { force: true });
  });
}

/** Inside the session's queue: the turn's line, and the turn held while its line refers to the record. */
async function commitTurn(sessionId: string, turn: TranscriptTurn, provider: string | null): Promise<void> {
  // The journal is the turn as drawn, its terminals too (@@@one-fold: an ACP session's turns are the journal's; the
  // record only fills in what the journal lacks). A terminal ending after its turn is a revision of the turn, a line.
  const line = lineOf(turn, sessionRecordHarnessForProvider(provider) !== null);
  await appendLine(sessionId, line);
  if (journalClosed(sessionId) || line.turn.items.every((element) => 'o' in element)) return;
  const file = heldFileOf(sessionId, line.key);
  await mkdir(join(root(), HELD), { recursive: true });
  await writeFile(`${file}.tmp`, JSON.stringify({ key: line.key, provider, turn }), 'utf8');
  await rename(`${file}.tmp`, file);
  noteHeld(sessionId);
}

/**
 * @@@held-turn-copy - A committed turn whose line refers to its agent's record, as the runtime drew it, until the fold
 * has read the record past it: the record holds all it refers to (the copy goes), or not (what it lacks is written
 * again in the turn's line from this copy: `fillJournalTurn`, which the host does when the fold says so,
 * `journal-fill.ts`). Never read by the fold: what the record holds is the fold's alone to find.
 */
const HELD = 'held';

function heldFileOf(sessionId: string, key: string): string {
  return join(root(), HELD, `${checked(sessionId)}.${digest(key)}.held`);
}

const heldListeners = new Set<(sessionId: string) => void>();
/** Sessions told before anyone listened: told to the first listener. */
const heldUntold = new Set<string>();
const noteHeld = (sessionId: string) => {
  if (heldListeners.size === 0) heldUntold.add(sessionId);
  for (const listener of heldListeners) listener(sessionId);
};

/** Told a session that now holds a turn (`@@@held-turn-copy`), those told before it listened first. */
export function onTurnHeld(listener: (sessionId: string) => void): () => void {
  heldListeners.add(listener);
  for (const sessionId of heldUntold) listener(sessionId);
  heldUntold.clear();
  return () => heldListeners.delete(listener);
}

/** Tells of each session holding a turn on disk (at a host's start: copies a host that ended left). */
export async function announceHeldTurns(): Promise<void> {
  for (const sessionId of new Set((await namesIn(HELD)).flatMap((name) => sessionOfCopy(name) ?? []))) noteHeld(sessionId);
}

/** The line keys of the turns a session holds. */
export async function heldTurnKeys(sessionId: string): Promise<string[]> {
  const keys: string[] = [];
  for (const name of await namesIn(HELD)) {
    if (sessionOfCopy(name) !== sessionId) continue;
    const raw = await readFile(join(root(), HELD, name), 'utf8').catch(() => null);
    if (raw !== null) keys.push((JSON.parse(raw) as { key: string }).key);
  }
  return keys;
}

/**
 * What the record turned out not to hold of a held turn (`refs`, as the fold names them), written again in its line
 * from the turn as drawn; then the copy goes. No copy: nothing to write (the fold draws what it did not find).
 */
export function fillJournalTurn(sessionId: string, key: string, refs: readonly string[]): Promise<void> {
  return queued(sessionId, async () => {
    const file = heldFileOf(sessionId, key);
    const raw = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (raw === null) return;
    const held = JSON.parse(raw) as { key: string; provider: string | null; turn: TranscriptTurn };
    await appendLine(sessionId, lineOf(held.turn, sessionRecordHarnessForProvider(held.provider) !== null, new Set(refs)));
    await rm(file, { force: true });
  });
}

/** A held turn the record holds all of: its copy goes. */
export function releaseHeldTurn(sessionId: string, key: string): Promise<void> {
  return queued(sessionId, () => rm(heldFileOf(sessionId, key), { force: true }));
}

async function namesIn(dir: string): Promise<string[]> {
  return readdir(join(root(), dir)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [] as string[];
    throw error;
  });
}

/**
 * @@@running-turn-copy - A late commit or revision may arrive after another turn has already written its copy.
 * Key both the atomic replacement and its removal by the same turn identity as the journal. A failed append leaves
 * that turn's last good copy recoverable even as the next turn streams.
 */
const RUNNING = 'running';
let generation = randomUUID();

function runningFileOf(sessionId: string, turn: TranscriptTurn): string {
  return join(root(), RUNNING, `${checked(sessionId)}.${digest(journalLineId(turn))}.running`);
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
  const key = journalLineId(left.turn);
  let saved = false;
  await eachTurnLine(sessionId, (id) => { saved ||= id === key; });
  if (!saved) {
    const turn: TranscriptTurn = { ...left.turn, outcome: { kind: 'error', reason: 'process_closed' }, endedAt: left.at };
    keepNativePromptReceipts(sessionId, turn);
    await commitTurn(sessionId, turn, left.providerId);
  }
  await rm(file, { force: true });
  return !saved;
}

/** At boot or worker restart, recover only copies from before the sweep, including older <session>.json files. */
export async function commitLeftRunningTurns(): Promise<string[]> {
  generation = randomUUID();
  const dir = join(root(), RUNNING);
  const committed: string[] = [];
  for (const name of await namesIn(RUNNING)) {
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

/** The session a running or held copy belongs to (`<session>.<turn digest>.running|held`, or an older `<session>.json`). */
function sessionOfCopy(name: string): string | undefined {
  return /^([A-Za-z0-9_-]{1,128})\.(?:json|[a-f0-9]{40}\.(?:running|held))$/.exec(name)?.[1];
}
