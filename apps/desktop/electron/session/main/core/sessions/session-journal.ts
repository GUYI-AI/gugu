import { createHash } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { appendFile, mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app } from 'electron';
import { markHistoryReverted, type TranscriptTurn } from '@gugu/session-core/acp';
import { UNRECORDED_PROMPT } from '@gugu/session-core/acp/native-prompt';
import type { JournalLine, SessionRecordLocator } from '@gugu/session-core/session-record';
import { eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { log } from '@main/lib/logger';
import { sessionRecordHarnessForProvider } from '../session-timeline/locate';
import { keepNativePromptReceipts } from './native-prompt-receipts';
import { keyedSerialQueue } from './keyed-serial-queue';

/**
 * Gugu's journal of each session (`@gugu/session-core` `sources/gugu-journal.ts` reads it): what no agent record
 * holds, one whole turn per line. The turns of a harness gugu has no record reader for, the turns gugu adds to
 * any session (an agent's notification to its owner), and a recorded turn's end that only the runtime saw (`recorded`).
 * A line is `{ id, at, turn }`; a later line with the same id is that turn again, changed (a late tail, a revision),
 * and takes its place.
 *
 * Writes for one session go one after another; a revert rewrites the file whole (temp file, then rename), which the
 * reader sees as a replaced file and reads again. A turn committed again unchanged (a reconnect commits its turns once
 * more) writes nothing: only a changed turn is a new line.
 */
const DIRECTORY = 'session-journal';

function root(): string {
  return join(app.getPath('userData'), DIRECTORY);
}

function fileOf(sessionId: string): string {
  // A session id goes into a file name.
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) throw new Error(`not a session id: ${sessionId}`);
  return join(root(), `${sessionId}.jsonl`);
}

/** 永久删除(已归档 → 永久删除)删掉这条会话的咕咕日志;没有就算了。 */
export async function dropJournal(sessionId: string): Promise<void> {
  lastLines.delete(fileOf(sessionId));
  await rm(fileOf(sessionId), { force: true });
}

export function journalLocator(sessionId: string): SessionRecordLocator {
  return { harness: 'gugu', providerSessionId: sessionId, roots: [root()] };
}

/** The line id of a turn: the runtime's turn id and when it started (runtime ids restart with the runtime). */
export function journalLineId(turn: Pick<TranscriptTurn, 'id' | 'startedAt'>): string {
  return `${turn.id}@${turn.startedAt ?? 0}`;
}

const queued = keyedSerialQueue();

/** The journal exists (empty if nothing was written yet), so a reader can tail it from the start. */
export async function ensureJournal(sessionId: string): Promise<void> {
  await mkdir(root(), { recursive: true });
  await (await open(fileOf(sessionId), 'a')).close();
}

export function journalHasTurns(sessionId: string): boolean {
  try { return statSync(fileOf(sessionId)).size > 0; } catch { return false; }
}

export function appendJournalTurn(sessionId: string, turn: TranscriptTurn, recorded = false): Promise<void> {
  const line: JournalLine = { id: journalLineId(turn), at: turn.startedAt ?? Date.now(), turn, ...(recorded ? { recorded: true as const } : {}) };
  return queued(sessionId, () => appendLine(sessionId, line, false));
}

/** `appendJournalTurn`, unless the journal already holds a line for this turn (same id): then nothing is written. */
function appendJournalTurnOnce(sessionId: string, turn: TranscriptTurn): Promise<void> {
  const line: JournalLine = { id: journalLineId(turn), at: turn.startedAt ?? Date.now(), turn };
  return queued(sessionId, () => appendLine(sessionId, line, true));
}

/**
 * The digest of the last line of each id in each journal file, read from the file the first time the session writes
 * and kept as it writes; a rewrite forgets it. A line starts with its id (`{"id":…`), so reading it hashes each line
 * and parses only that id.
 */
const lastLines = new Map<string, Map<string, string>>();
const digest = (text: string) => createHash('sha1').update(text).digest('hex');

async function lastLinesOf(sessionId: string): Promise<Map<string, string>> {
  const known = lastLines.get(fileOf(sessionId));
  if (known) return known;
  const lines = new Map<string, string>();
  await eachLine(sessionId, (raw) => {
    const id = /^\{"id":("(?:[^"\\]|\\.)*")/.exec(raw)?.[1];
    lines.set(id === undefined ? (JSON.parse(raw) as JournalLine).id : (JSON.parse(id) as string), digest(raw));
  });
  lastLines.set(fileOf(sessionId), lines);
  return lines;
}

/**
 * Inside the session's queue: appends `line`, unless the journal's last line of its id is the same line, or with
 * `once`, unless the journal has a line of its id at all.
 */
async function appendLine(sessionId: string, line: JournalLine, once: boolean): Promise<void> {
  const known = await lastLinesOf(sessionId);
  const text = JSON.stringify(line);
  const hash = digest(text);
  const last = known.get(line.id);
  if (once ? last !== undefined : last === hash) return;
  await mkdir(root(), { recursive: true });
  await appendFile(fileOf(sessionId), `${text}\n`, 'utf8');
  known.set(line.id, hash);
}

/**
 * Each line of a session's journal, read as a stream: a journal written before a turn was kept once per change can
 * be larger than the longest string a read of the whole file may make.
 */
async function eachLine(sessionId: string, take: (raw: string) => void): Promise<void> {
  const stream = createReadStream(fileOf(sessionId), { encoding: 'utf8' });
  try {
    for await (const raw of createInterface({ input: stream, crlfDelay: Infinity })) if (raw.trim()) take(raw);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  } finally {
    stream.destroy();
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

async function rewrite(sessionId: string, lines: Iterable<JournalLine>): Promise<void> {
  lastLines.delete(fileOf(sessionId));
  const file = fileOf(sessionId);
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, [...lines].map((line) => `${JSON.stringify(line)}\n`).join(''), 'utf8');
  await rename(tmp, file);
}

/** Keep the old timeline under its original turn IDs before the session row moves to a new engine record. */
export function keepHistoryAcrossRestart(sessionId: string, providerSessionId: string, pages: AsyncIterable<readonly TranscriptTurn[]>): Promise<void> {
  return queued(sessionId, async () => {
    await ensureJournal(sessionId);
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
      await rename(tmp, file);
      lastLines.delete(file);
    } finally {
      await rm(tmp, { force: true });
    }
  });
}

/** The journal's turns, in order (the last line of each id). */
export async function journalTurns(sessionId: string): Promise<TranscriptTurn[]> {
  return [...(await readLines(sessionId)).values()].map((line) => line.turn);
}

/**
 * Where a resumed runtime numbers its turns from: past every runtime turn the journal names, its own turns and the
 * turns its owner notifications came from. A notification joins its turn by that id, so a new turn must not take it.
 */
export async function journalTurnIndexBase(sessionId: string): Promise<number> {
  let max = -1;
  for (const line of (await readLines(sessionId)).values()) {
    const sources = [line.turn.id, ...line.turn.items.flatMap((item) => item.kind === 'message' && item.ownerNotification?.sourceTurnId ? [item.ownerNotification.sourceTurnId] : [])];
    for (const id of sources) {
      const index = /:turn:(\d+)$/.exec(id)?.[1];
      if (index !== undefined) max = Math.max(max, Number(index));
    }
  }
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
 * A person's input the agent took but keeps no record of (`UNRECORDED_PROMPT`: a Codex `/goal` command is a thread goal,
 * not a user message). The record's turn has the agent's work and no input, so the input is kept here as a turn of its
 * own; the timeline places it before the record's turn by when it started.
 */
function journalUnrecordedInput(sessionId: string, turn: TranscriptTurn): void {
  const items = turn.items.filter((item) => item.kind === 'message' && item.role === 'user' && item._meta?.[UNRECORDED_PROMPT] === true);
  if (items.length === 0) return;
  // A turn of its own, so not under the name of the turn it asked for (`@@@turn-identity`).
  const { referenceId: _name, ...rest } = turn;
  const input: TranscriptTurn = { ...rest, id: `${turn.id}~input`, items, outcome: { kind: 'done' }, endedAt: turn.startedAt };
  // A turn can be committed again (a reconnect commits the same turn once more): its input is written once.
  void appendJournalTurnOnce(sessionId, input).catch((error: unknown) => {
    log.warn('sessionJournal: an unrecorded input was not written', { sessionId, error: String(error) });
  });
}

/**
 * Gugu's own notices on a turn (`session-notice`: the session opened on another model, or under another permission than
 * the one picked) are events only the runtime saw; an agent's record never has them. They are kept here as a turn of their
 * own, placed by when the turn started. A notice the provider sent (`provider-notice`) comes with the record and stays there.
 */
function journalRuntimeNotices(sessionId: string, turn: TranscriptTurn): void {
  const items = turn.items.filter((item) => item.kind === 'session-notice' && item.code !== 'provider-notice');
  if (items.length === 0) return;
  const notices: TranscriptTurn = { ...turn, id: `${turn.id}~notices`, items, outcome: { kind: 'done' }, endedAt: turn.startedAt };
  // Committed again on a reconnect: written once.
  void appendJournalTurnOnce(sessionId, notices).catch((error: unknown) => {
    log.warn('sessionJournal: a session notice was not written', { sessionId, error: String(error) });
  });
}

/**
 * A turn the runtime committed, kept here when its agent keeps no record gugu reads. With a record, the record has
 * the turn, but not always how it ended when that was not a plain finish: a failure only the runtime saw (the engine
 * died mid-turn, a prompt never delivered; a revision when the exit comes after), or a stop the agent wrote no end
 * for (Qwen answers a kill with a cancelled turn and leaves its record open). Such a turn is kept as `recorded`, for
 * its outcome. A replay is history the runtime read back, already here.
 */
export function journalCommittedTurn(event: { sessionId: string; providerId?: string; source: string; turn: TranscriptTurn }): Promise<void> {
  if (event.source === 'replay') return Promise.resolve();
  const provider = event.providerId ?? db.select({ provider: sessions.provider }).from(sessions).where(eq(sessions.id, event.sessionId)).get()?.provider;
  const recorded = sessionRecordHarnessForProvider(provider) !== null;
  if (recorded) journalUnrecordedInput(event.sessionId, event.turn);
  if (recorded) journalRuntimeNotices(event.sessionId, event.turn);
  if (recorded && event.turn.outcome?.kind !== 'error' && event.turn.outcome?.kind !== 'cancelled') return Promise.resolve();
  // A recorded turn gives the record's copy its end and, when the record holds less, its items (`withJournalTurns`);
  // the record's copy keeps its own terminals. Their copy here would be read by nobody, and would make every exit of a
  // terminal the turn started a changed line.
  const { terminals: _terminals, ...ended } = event.turn;
  return appendJournalTurn(event.sessionId, recorded ? ended : event.turn, recorded).catch((error: unknown) => {
    log.warn('sessionJournal: a committed turn was not written', { sessionId: event.sessionId, error: String(error) });
  });
}

/**
 * @@@running-turn-copy - the turn a session is running, as far as the runtime has streamed it, one file per session
 * (`running-turns.ts` keeps it current). The runtime commits a turn that ends, even one that ends badly, and the commit
 * goes to the journal; a turn the host itself died in (quit, crash, update) is never committed, and an agent that died
 * with it never wrote its reply to its own record. Its copy is left here, and the next host commits it, as failed.
 */
const RUNNING = 'running';

function runningFileOf(sessionId: string): string {
  fileOf(sessionId);
  return join(root(), RUNNING, `${sessionId}.json`);
}

export function keepRunningTurn(sessionId: string, providerId: string, turn: TranscriptTurn): Promise<void> {
  return queued(sessionId, async () => {
    const file = runningFileOf(sessionId);
    await mkdir(join(root(), RUNNING), { recursive: true });
    await writeFile(`${file}.tmp`, JSON.stringify({ at: Date.now(), providerId, turn }), 'utf8');
    await rename(`${file}.tmp`, file);
  });
}

export function dropRunningTurn(sessionId: string): Promise<void> {
  return queued(sessionId, () => rm(runningFileOf(sessionId), { force: true }));
}

/**
 * At boot, before any session runs: each running turn the last host left, committed as failed when its copy was written.
 * Its agent's process went down with that host; nobody stopped the turn (turn-identity C6).
 */
export async function commitLeftRunningTurns(): Promise<string[]> {
  const names = await readdir(join(root(), RUNNING)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [] as string[];
    throw error;
  });
  const committed: string[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const sessionId = name.slice(0, -'.json'.length);
    const left = JSON.parse(await readFile(join(root(), RUNNING, name), 'utf8')) as { at: number; providerId: string; turn: TranscriptTurn };
    const turn: TranscriptTurn = { ...left.turn, outcome: { kind: 'error', reason: 'process_closed' }, endedAt: left.at };
    // What was sent, as a committed live turn keeps it: the receipts of its prompt and the session context it carried.
    keepNativePromptReceipts(sessionId, turn);
    await journalCommittedTurn({ sessionId, providerId: left.providerId, source: 'host-exit', turn });
    await dropRunningTurn(sessionId);
    committed.push(sessionId);
  }
  return committed;
}
