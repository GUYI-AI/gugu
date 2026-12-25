import { createHash, randomUUID } from 'node:crypto';
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { appendFile, mkdir, open, readdir, readFile, rename, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { readAllLines } from '@gugu/core/local/jsonl.mjs';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import { JOURNAL_VERSION, decodeJournalTurn, encodeJournalTurn, identityKeys, journalFileMissing, journalV2Name, unreachableLink, journalV3Lines, journalV4Lines, journalV5Converter, parseJournalLine, turnLine, undoneFills, wholeNames, type JournalLine, type JournalSource, type JournalV2Line, type SessionRecordLocator } from '@gugu/session-core/session-record';
import { eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { sessionDataDir } from '@main/db/session-data-dir';
import { timelineArchiveFile } from '../session-timeline/archive-store';
import { publishCheckpoint, withCheckpointWrite } from '../session-timeline/checkpoint-write';
import type { Conversion } from '../session-timeline/journal-convert';
import { sessionRecordHarnessForProvider } from '../session-timeline/locate';
import { keepNativePromptReceipts } from './native-prompt-receipts';
import { keyedSerialQueue } from './keyed-serial-queue';
import { sessionWasPermanentlyDeleted } from './session-tombstones';
import { log } from '@main/lib/logger';
import { SESSION_JOURNAL_DIR } from '../../../../../shared/session-layout';

/**
 * Gugu's journal of each session (`@gugu/session-core` `sources/gugu-journal.ts` reads it, `journal-v2.ts` says its
 * lines): every turn its runtime committed, as the host drew it (`src`: the record its agent keeps of it, named by a
 * `source` line, which each item the agent numbered is a reference into), and the turns gugu adds to any session (an agent's
 * notification to its owner). A later turn line with the same key is that turn again, changed (a late tail, a
 * revision, what the record turned out not to hold), and takes its place; a revert is a line too.
 *
 * The file (`<session>.v2.jsonl`) is only appended to: its head names the v1 file it goes on from, which is never
 * written again, until that history is converted to v2 lines (`journal-convert.ts`, `<session>.v2base.jsonl`) and
 * checked; then the file goes on from the conversion (its `base` line) and the v1 file is deleted. Writes for one
 * session run in order. A replacement (a restart's history, the switch to a conversion) invalidates the checkpoint
 * before the rename, so both live readers and readers reopening the session start over. Recommitting an unchanged
 * turn in the same run writes nothing.
 */
/**
 * @@@turn-lifecycle - Where one turn of a session is, from its runtime drawing it to a reader, and what ends each copy.
 * The journal line and the agent's record are the facts; every other row is a copy that goes once a later row has it.
 *
 * | # | Copy | Where | Written by | Gone when |
 * |---|------|-------|------------|-----------|
 * | 1 | the running turn | memory, host (`RecordTimeline.runtimeTurn`) | `syncActiveTurn` | the runtime's next turn: it moves to row 3 |
 * | 2 | running copy (@@@running-turn-copy) | `running/<session>.<turn>.running` | `keepRunningTurn` | its commit (`journalCommittedTurn`); one a crash left: committed as an error at boot (`commitLeftRunningTurns`) |
 * | 3 | let go, not read back yet | memory, host (`RecordTimeline.heldTurns`) | `syncActiveTurn` | the fold read its line (`journaled`) or stored it (`onFold`), or the runtime took it back (`tookOver`) |
 * | 4 | journal line | `<session>.v2.jsonl` (`lineOf` → `encodeJournalTurn`) | `commitTurn` | never: a later line with its key replaces it, a revert line removes it |
 * | 5 | held copy (@@@held-turn-copy), as drawn | `held/<session>.<line key>.held` | `commitTurn`, when the line refers to the record | `journal-fill.ts`: the fold stored it with all it refers to (`releaseHeldTurn`), or said what the record lacks (`fillJournalTurn`); a record nothing more is read past (`keepHeldWhole`) |
 * | 6 | folded turn | fold process: `TurnFold` tail, then turn store segments (@@@no-resident-turns) | the fold (@@@one-fold) | a later line of it replaces it in place (`replaceStored`); the fold starting over drops the store generation |
 * | 7 | reader's turn | desktop and phone (`timeline-cache.ts`, `agent-watch-store.ts`) | patches by turn id | the patch that removes its id, or a snapshot after a reset |
 *
 * A reader sees row 6, with rows 3 and 1 drawn over it (`RecordTimeline.liveTurns`) until the fold has them. Rows 2 and
 * 5 are never read by the fold: they only make the journal line (row 4) whole after a crash or a record that lacks
 * something.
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

/** The v1 journal converted to v2 lines (`journal-convert.ts`), which the v2 file goes on from once it names it (`base`). */
function baseFileOf(sessionId: string): string {
  return join(root(), `${checked(sessionId)}.v2base.jsonl`);
}

/** A conversion's own directory (`Conversion.work`), and where a conversion that folded differently is said. */
const CONVERT = 'convert';
const convertWorkOf = (sessionId: string) => join(root(), CONVERT, checked(sessionId));
const differsFileOf = (sessionId: string) => join(root(), CONVERT, `${checked(sessionId)}.differs`);

/**
 * 永久删除(已归档 → 永久删除)删掉这条会话的咕咕日志和它留下的运行中副本;没有就算了。在这条会话的队列里跑:排在它前面的写
 * 先写完再删;排在它后面的写见到墓碑就不写(`@@@journal-closed`)。
 */
export function dropJournal(sessionId: string): Promise<void> {
  return queued(sessionId, async () => {
    forget(fileOf(sessionId));
    await rm(fileOf(sessionId), { force: true });
    await rm(v1FileOf(sessionId), { force: true });
    await rm(baseFileOf(sessionId), { force: true });
    await rm(`${baseFileOf(sessionId)}.part`, { force: true });
    await rm(convertWorkOf(sessionId), { recursive: true, force: true });
    await rm(differsFileOf(sessionId), { force: true });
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

/** The journal files this run made or found in the current format (`JOURNAL_VERSION`). */
const current = new Set<string>();

/**
 * Inside the session's queue (a delete's `dropJournal` is in it too): the journal with only its head, unless the
 * session was deleted or it is there; one that is there in an older format is migrated first (`migrateJournal`). The
 * head names the v1 file the session's history goes on from, and how long it is: nothing writes that file again.
 */
async function createJournalFile(sessionId: string): Promise<void> {
  if (journalClosed(sessionId)) return;
  const file = fileOf(sessionId);
  if (current.has(file)) return;
  if (await exists(file)) {
    await migrateJournal(sessionId);
    await endLastLine(file);
    current.add(file);
    return;
  }
  await mkdir(root(), { recursive: true });
  const v1 = await stat(v1FileOf(sessionId)).catch(async (error: unknown) => {
    if (await journalFileMissing(v1FileOf(sessionId), error)) return null;
    throw error;
  });
  const head: JournalV2Line = {
    k: 'head', v: JOURNAL_VERSION, journalId: randomUUID(), sessionId, createdAt: Date.now(),
    ...(v1 && v1.size > 0 ? { prefix: { v1: `${sessionId}.jsonl`, size: v1.size } } : {}),
  };
  const tmp = `${file}.${process.pid}.head.tmp`;
  await writeFile(tmp, `${JSON.stringify(head)}\n`, 'utf8');
  await rename(tmp, file);
  current.add(file);
}

/** A last line cut short (@@@torn-line) is ended, or the next line appended would be the rest of it and be lost with it. */
async function endLastLine(file: string): Promise<void> {
  const { size } = await stat(file);
  if (size > 0 && !endsLineAt(file, size)) await appendFile(file, '\n', 'utf8');
}

/**
 * @@@journal-v3-migration - A journal of an older format, and the base it goes on from, rewritten in the current one
 * (`JOURNAL_VERSION`) once, before anything of this run reads or writes it, a format at a time. Format 2 becomes 3
 * (`journalV3Lines`): the record its turns referred to is the one the session row names (`rowSource`). Format 3 becomes
 * 4 (`journalV4Lines`): its Claude compactions are written whole, the Claude records being the `source` lines of that
 * harness (`claudeSeqs`). Format 4 becomes 5 (`journalV5Converter`, `@@@fill-kept`): the fills later lines of a turn
 * wrote over are held whole again, which a first read of the format 4 lines finds (`undoneFills`). Copied line by line
 * (a journal can be longer than a string may be), and replaced as `switchToBase` replaces it: the checkpoint is
 * invalidated before the renames. One that fails throws, and leaves the journal as it was for the next open to migrate
 * again. Goes once every stable client has migrated its journals.
 */
async function migrateJournal(sessionId: string): Promise<void> {
  const file = fileOf(sessionId);
  const lead = await leadOf(file);
  const version = lead?.head?.v as number | undefined;
  if (version !== 2 && version !== 3 && version !== 4) return;
  const source = version === 2 ? rowSource(sessionId) : null;
  const at = Date.now();
  const base = lead?.base ? baseFileOf(sessionId) : null;
  const files = base ? [base, file] : [file];
  // Format 2 names its record only once migrated: as its row names it, seq 0 (`journalV3Lines`).
  const claude = version === 2 ? new Set(source?.harness === 'claude' ? [0] : []) : version === 3 ? await claudeSeqs(file) : new Set<number>();
  const v4 = (one: string) => version === 4 ? readAllLines(one) : journalV4Lines(version === 2 ? journalV3Lines(readAllLines(one), source, at) : readAllLines(one), claude);
  try {
    const v5 = journalV5Converter(await undoneFills(files.map(v4)));
    for (const one of files) await writeLines(`${one}.migrate.tmp`, v5(v4(one)));
    await replaceJournal(sessionId, `${file}.migrate.tmp`, base ? { tmp: `${base}.migrate.tmp`, file: base } : undefined);
  } finally {
    for (const one of files) await rm(`${one}.migrate.tmp`, { force: true });
  }
}

/** The `seq` of each `source` line of `file` that names a Claude record (`journalV4Lines`). */
async function claudeSeqs(file: string): Promise<Set<number>> {
  const seqs = new Set<number>();
  for await (const raw of readAllLines(file)) {
    // Only a `source` line is parsed: a turn line can be longer than a string may be.
    if (!raw.startsWith('{"k":"source"')) continue;
    const line = parseJournalLine(raw);
    if (line?.k === 'source' && line.harness === 'claude') seqs.add(line.seq);
  }
  return seqs;
}

async function writeLines(file: string, lines: AsyncIterable<string>): Promise<void> {
  const output = await open(file, 'w');
  try {
    for await (const raw of lines) await output.write(`${raw}\n`);
    await output.sync();
  } finally {
    await output.close();
  }
}

/**
 * The record a turn's references are into: the agent session its harness ran, and the file the harness said it
 * writes. None: the harness keeps no record gugu reads, or which session it ran is not known; its turns are kept whole.
 */
export function recordSource(provider: string | null | undefined, providerSessionId: string | null | undefined, path?: string): JournalSource | null {
  const harness = sessionRecordHarnessForProvider(provider ?? null);
  return harness && providerSessionId ? { harness, providerSessionId, ...(path ? { path } : {}) } : null;
}

/** The record the session row names: its agent session, else the one its harness reported a file for (`nativeRecord`). */
function rowSource(sessionId: string): JournalSource | null {
  const row = db.select({ provider: sessions.provider, providerSessionId: sessions.providerSessionId, config: sessions.config })
    .from(sessions).where(eq(sessions.id, sessionId)).get();
  const reported = row?.config?.nativeRecord;
  const id = row?.providerSessionId ?? reported?.providerSessionId;
  return recordSource(row?.provider, id, reported?.providerSessionId === id ? reported?.path : undefined);
}

/** A record the journal names: its seq, and its path once known. */
type Named = { seq: number; at: number; path?: string };
/** The `source` lines of each journal file this run read or wrote: the records of each agent session in order, and the next seq. */
const sources = new Map<string, { records: Map<string, Named[]>; next: number }>();
const sourceName = (source: JournalSource) => `${source.harness}\u0000${source.providerSessionId}`;

/**
 * Inside the session's queue: the seq of `source`'s line, found by its agent session (a late commit of an earlier
 * session refers to that session's record, not the last one named), or appended when the journal names it nowhere.
 * A harness may say where it writes the record only after the first commit (Claude Code from its first prompt's hook):
 * a path learned for a record named without one is that seq's line again. Another path for the same agent session
 * (Claude Code after `/clear`) is another record, a new seq, so the turns before it keep referring to the file they
 * were written into. A commit with a path finds its record by it; one without, the agent session's latest record.
 * A record's line says when it began (`at`): when the turn that named it began, so a turn with no record that ran in
 * that turn (an owner notification, committed before it) is placed with it (`JournalSegment`), not with the record before.
 */
async function sourceSeq(sessionId: string, source: JournalSource, at: number): Promise<number> {
  await createJournalFile(sessionId);
  const known = await sourcesOf(sessionId);
  const list = known.records.get(sourceName(source)) ?? [];
  const latest = list.at(-1);
  const named = namedOf(known, source);
  if (named) return named.seq;
  // Its path learned: the record named without one. Otherwise a record the journal does not name yet, which closes
  // the segment before it: its held turns are written whole first, into it (`keepHeldWhole`).
  const learned = latest?.path === undefined ? latest : undefined;
  if (!learned) await keepHeldWhole(sessionId);
  const seq = learned?.seq ?? known.next++;
  const began = learned?.at ?? at;
  await appendLine(sessionId, { k: 'source', seq, at: began, ...source });
  if (learned) learned.path = source.path; else list.push({ seq, at: began, ...(source.path ? { path: source.path } : {}) });
  known.records.set(sourceName(source), list);
  return seq;
}

/** The record line naming `source`: by its path, else the agent session's latest. */
function namedOf(known: { records: Map<string, Named[]> }, source: JournalSource): Named | undefined {
  const list = known.records.get(sourceName(source)) ?? [];
  return source.path === undefined ? list.at(-1) : list.find((one) => one.path === source.path);
}

/** The `source` lines of the session's journal, read once a run (then kept as they are written). */
async function sourcesOf(sessionId: string): Promise<{ records: Map<string, Named[]>; next: number }> {
  const file = fileOf(sessionId);
  const known = sources.get(file);
  if (known) return known;
  const found = { records: new Map<string, Named[]>(), next: 0 };
  await linesOf(file, (raw) => {
    const line = raw.startsWith('{"k":"source"') ? parseJournalLine(raw) : null;
    if (line?.k !== 'source') return;
    const list = found.records.get(sourceName(line)) ?? [];
    const again = list.find((one) => one.seq === line.seq);
    if (again) again.path = line.path; else list.push({ seq: line.seq, at: line.at, ...(line.path ? { path: line.path } : {}) });
    found.records.set(sourceName(line), list);
    found.next = Math.max(found.next, line.seq + 1);
  });
  sources.set(file, found);
  return found;
}

/** What this run knows of a journal file, forgotten when the file is replaced or deleted. */
function forget(file: string): void {
  written.delete(file);
  kept.delete(file);
  current.delete(file);
  sources.delete(file);
}

/**
 * Whether the session's journal holds a turn: its v1 file is not empty, or its v2 file holds more than its head. A file
 * that cannot be read (a link out of reach, @@@unreachable-journal) is taken to: opening the journal says why.
 */
export function journalHasTurns(sessionId: string): boolean {
  try { if (statSync(v1FileOf(sessionId)).size > 0) return true; } catch (error) { if (!missingSync(v1FileOf(sessionId), error)) return true; }
  try { return statSync(fileOf(sessionId)).size > firstLineBytes(fileOf(sessionId)); } catch (error) { return !missingSync(fileOf(sessionId), error); }
}

/** `journalFileMissing` where only a synchronous answer will do: not there, and not behind a link out of reach. */
function missingSync(file: string, error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT' && unreachableLink(file) === null;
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
 * A turn's line. `src`: the `source` line of the record its agent keeps of it, what the agent numbered being references
 * into that record (`encodeJournalTurn`), which the line names when it holds one; `whole`: references written whole
 * instead, what the record turned out not to hold.
 */
function lineOf(turn: TranscriptTurn, src: number | null, whole?: ReadonlySet<string>): Extract<JournalV2Line, { k: 'turn' }> {
  return turnLine(journalLineId(turn), turn.startedAt ?? Date.now(), encodeJournalTurn(turn, src !== null, whole), src);
}

/**
 * A turn gugu adds, kept whole: no runtime is drawing it, so nothing would fill in what a record turned out not to hold
 * (an owner notification; a turn only the old turn table held).
 */
export function appendJournalTurn(sessionId: string, turn: TranscriptTurn): Promise<void> {
  return appendJournalLines(sessionId, [{ id: journalLineId(turn), at: turn.startedAt ?? Date.now(), turn }]);
}

/** Turns gugu adds, kept whole as `appendJournalTurn` keeps one, each under its line id. */
export function appendJournalLines(sessionId: string, lines: readonly JournalLine[]): Promise<void> {
  return queued(sessionId, async () => {
    for (const { id, at, turn } of lines) {
      await appendLine(sessionId, { k: 'turn', key: id, at, turn: encodeJournalTurn(turn, false) });
    }
  });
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
  try {
    await appendFile(file, `${text}\n`, 'utf8');
  } catch (error) {
    // It may have written part of the line (a full disk): the next write looks at the file again (`endLastLine`).
    forget(file);
    throw error;
  }
  if (key !== null) known.set(key, hash);
  if (line.k === 'turn') kept.get(file)?.set(line.key, wholeNames(line.turn));
}

/**
 * The agent's items the last line of each turn holds whole (`@@@fill-kept`), by line key, for each journal file: read
 * from the file at a session's first commit of this run, then kept as lines are appended.
 */
const kept = new Map<string, Map<string, Set<string>>>();

/** Inside the session's queue: what the last line of turn `key` holds whole of the agent's items (`@@@fill-kept`). */
async function keptWhole(sessionId: string, key: string): Promise<Set<string>> {
  const file = fileOf(sessionId);
  let known = kept.get(file);
  if (!known) {
    const found = new Map<string, Set<string>>();
    const read = (raw: string) => {
      const line = parseJournalLine(raw);
      if (line?.k !== 'turn') return;
      found.set(line.key, wholeNames(line.turn));
    };
    if ((await leadOf(file))?.base) await linesOf(baseFileOf(sessionId), read);
    await linesOf(file, read);
    kept.set(file, known = found);
  }
  return known.get(key) ?? new Set();
}

async function linesOf(file: string, take: (raw: string) => void): Promise<void> {
  try {
    for await (const raw of readAllLines(file)) if (raw.trim()) take(raw);
  } catch (error) {
    if (await journalFileMissing(file, error)) return;
    throw error;
  }
}

/**
 * A line's key as written first in it (`{"k":"turn","key":…` / v1 `{"id":…`), parsing only that: a line cut short after
 * its key (@@@torn-line) still has one, and is no line once it is parsed.
 */
const v2Key = (raw: string): string | null => {
  const key = /^\{"k":"turn","key":("(?:[^"\\]|\\.)*")/.exec(raw)?.[1];
  if (key !== undefined) return JSON.parse(key) as string;
  const line = parseJournalLine(raw);
  return line?.k === 'turn' ? line.key : null;
};
const v1Id = (raw: string): string | null => {
  const id = /^\{"id":("(?:[^"\\]|\\.)*")/.exec(raw)?.[1];
  return id === undefined ? parseJournalLine<JournalLine>(raw)?.id ?? null : (JSON.parse(id) as string);
};

/**
 * Each turn line of a session's journal, oldest first, read as a stream: the history its v2 file goes on from (the
 * conversion its `base` line names, else all of the v1 file its head names, nothing writing it since), then the v2
 * file's turn lines. `read` parses one, its references as their shells (`decodeJournalTurn`), null when it was
 * cut short (@@@torn-line); `raw` is the line as written. A journal written before a turn was kept once per change can be larger than the longest string a read of
 * the whole file may make.
 */
async function eachTurnLine(sessionId: string, take: (id: string, read: () => JournalLine | null, raw: string) => void): Promise<void> {
  const v2 = fileOf(sessionId);
  const lead = await leadOf(v2);
  const v2Lines = (file: string) => linesOf(file, (raw) => {
    const key = v2Key(raw);
    if (key === null) return;
    take(key, () => {
      const line = parseJournalLine(raw);
      return line?.k !== 'turn' ? null : { id: line.key, at: line.at, turn: decodeJournalTurn(line.turn) ?? { ...line.turn, items: [] } };
    }, raw);
  });
  // A base the v2 file names and that is not there is a journal that cannot be read, as the journal source finds it.
  if (lead?.base && !(await exists(baseFileOf(sessionId)))) throw new Error(`session ${sessionId}: the journal goes on from ${lead.base.file}, which is not there`);
  if (lead?.base) await v2Lines(baseFileOf(sessionId));
  else if (lead === undefined || lead.head?.prefix) await linesOf(v1FileOf(sessionId), (raw) => {
    const id = v1Id(raw);
    if (id !== null) take(id, () => parseJournalLine<JournalLine>(raw), raw);
  });
  if (lead === undefined) return;
  await v2Lines(v2);
}

/** A v2 file's head and `base` line (null when its first lines are not those); undefined: there is no v2 file. */
async function leadOf(file: string): Promise<{ head: Extract<JournalV2Line, { k: 'head' }> | null; base: Extract<JournalV2Line, { k: 'base' }> | null } | undefined> {
  const lines: (JournalV2Line | null)[] = [];
  try {
    for await (const raw of readAllLines(file)) {
      lines.push(parseJournalLine(raw));
      if (lines.length === 2) break;
    }
  } catch (error) {
    if (await journalFileMissing(file, error)) return undefined;
    throw error;
  }
  const [head, second] = lines;
  return { head: head?.k === 'head' ? head : null, base: second?.k === 'base' ? second : null };
}

/**
 * Invalidate before rename. Even a crash between the two can then only cost a reread. `base`: the file it goes on from,
 * replaced first.
 */
async function replaceJournal(sessionId: string, tmp: string, base?: { tmp: string; file: string }): Promise<void> {
  const file = fileOf(sessionId);
  const checkpoint = timelineArchiveFile(sessionId);
  await withCheckpointWrite(checkpoint, async () => {
    if (checkpoint) await publishCheckpoint(checkpoint, null);
    if (base) await rename(base.tmp, base.file);
    await rename(tmp, file);
    forget(file);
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
        await write({ k: 'head', v: JOURNAL_VERSION, journalId: randomUUID(), sessionId, createdAt: Date.now() });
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
      // The new file goes on from nothing: the history it holds whole was all the v1 file or its conversion held.
      await rm(v1FileOf(sessionId), { force: true });
      await rm(baseFileOf(sessionId), { force: true });
    } finally {
      await rm(tmp, { force: true });
    }
  });
}

/** The journal's turns, in order (the last line of each id), a reference as its item's shell (`decodeJournalTurn`). */
export async function journalTurns(sessionId: string): Promise<TranscriptTurn[]> {
  const lines = new Map<string, TranscriptTurn>();
  await eachTurnLine(sessionId, (id, read) => {
    const line = read();
    if (!line) return;
    lines.delete(id);
    lines.set(id, line.turn);
  });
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
  await eachTurnLine(sessionId, (id, read) => {
    const line = wanted(turnIdOf(id)) ? read() : null;
    if (line) lines.set(id, line);
  });
  return lines;
}

/** Owner notifications are journal turns under these ids (`owner-notifications.ts`). */
export const OWNER_NOTIFICATION_ID = 'owner-notify:';

/** A turn line's own `seq`, as its writer puts it: after the turn's id and reference, before its items' (`openTurn`). */
const TURN_SEQ = /"turn":\{"id":"(?:[^"\\]|\\.)*",(?:"referenceId":"(?:[^"\\]|\\.)*",)?"seq":(\d+)[,}]/;

/**
 * Where a resumed runtime numbers its turns from: past every turn the journal holds (its `seq`), and past every
 * runtime turn the journal names, its own turns and the turns its owner notifications came from. A notification joins
 * its turn by that id, so a new turn must not take it. A runtime turn is named by its reference (`source:<uuid>`), not
 * by its index (`:turn:<n>`), since #4190: only its seq says where it was. Counted from 0, a resumed
 * runtime's turns take the seq of the session's first turns, and a timeline keyed by seq loses them.
 */
export async function journalTurnIndexBase(sessionId: string): Promise<number> {
  let max = -1;
  const take = (id: string) => {
    const index = /:turn:(\d+)$/.exec(id)?.[1];
    if (index !== undefined) max = Math.max(max, Number(index));
  };
  await eachTurnLine(sessionId, (lineId, read, raw) => {
    const id = turnIdOf(lineId);
    take(id);
    const seq = TURN_SEQ.exec(raw)?.[1];
    max = Math.max(max, seq !== undefined ? Number(seq) : read()?.turn.seq ?? -1);
    if (!id.startsWith(OWNER_NOTIFICATION_ID)) return;
    for (const item of read()?.turn.items ?? []) {
      if (item.kind === 'message' && item.ownerNotification?.sourceTurnId) take(item.ownerNotification.sourceTurnId);
    }
  });
  // A message its engine never took keeps its place between two turns when a restart keeps the history (`placeAmong`).
  return Math.floor(max) + 1;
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
 * The conversion of a session's v1 journal (`journal-convert.ts`), when it has one to convert; its v2 file is made
 * first, its head naming how much of the v1 file it goes on from. None: no v1 file, or a conversion of it folded
 * differently (`keepV1`). What a build before v2 wrote into the v1 file since is kept first (@@@rollback-v1). A v1 file
 * the v2 file no longer goes on from is then deleted here: one a verified conversion replaced (a host that ended before
 * `deleteV1`), one a restart's history replaced (`keepHistoryAcrossRestart`), or one made again.
 */
export function journalConversion(sessionId: string): Promise<Conversion | null> {
  return queued(sessionId, async () => {
    const v1 = v1FileOf(sessionId);
    if (journalClosed(sessionId) || !(await exists(v1))) return null;
    await createJournalFile(sessionId);
    const lead = await leadOf(fileOf(sessionId));
    const prefix = lead?.head?.prefix;
    const goesOnFromV1 = await keepRolledBack(sessionId, lead);
    if (lead?.base || !prefix || !goesOnFromV1) {
      await rm(v1, { force: true });
      return null;
    }
    if (await exists(differsFileOf(sessionId))) return null;
    // The record the conversion's references are into: the one the fold reads them from, the session row's.
    const source = rowSource(sessionId);
    return { v1, size: prefix.size, base: baseFileOf(sessionId), work: convertWorkOf(sessionId), src: source ? await sourceSeq(sessionId, source, 0) : null };
  });
}

type Held = { ids: Set<string>; keys: Set<string> };
const hold = (held: Held, id: string, turn: TranscriptTurn) => {
  held.ids.add(id).add(journalLineId(turn));
  for (const key of identityKeys(turn)) held.keys.add(key);
};
const holds = (held: Held, { id, turn }: JournalLine) => held.ids.has(id) || held.ids.has(journalLineId(turn)) || [...identityKeys(turn)].some((key) => held.keys.has(key));

/**
 * @@@rollback-v1 - A v1 file the v2 file does not go on from as it is, written by a build before v2 (a rollback):
 * appended to (a commit's line, `<turn id>@<start>`), made again, or replaced with the history its runtime read back
 * on a restart (`<turn id>`). Its turns the journal does not hold are appended to the v2 file whole, before the v1 file
 * goes or is cut back to what the v2 head goes on from. A turn the journal holds (by its line id, or what its agent
 * numbered in it, `identityKeys`) is skipped, a revision of it too: a late line of a stored turn is drawn twice. The
 * journal is read whole for it, in the session's queue, only when the v1 file holds something past what the v2 file
 * goes on from. Goes with the v1 reader. False: the v1 file is no longer the one the v2 head goes on from.
 */
async function keepRolledBack(sessionId: string, lead: Awaited<ReturnType<typeof leadOf>>): Promise<boolean> {
  const v1 = v1FileOf(sessionId);
  const size = (await stat(v1)).size;
  if (size === (lead?.base?.from.size ?? lead?.head?.prefix?.size)) return true;
  // Only the v1 file the head goes on from holds that history: one appended to ends a line where the head says it ends.
  const prefix = lead?.base ? undefined : lead?.head?.prefix?.size;
  const same = prefix !== undefined && size > prefix && endsLineAt(v1, prefix);
  const held: Held = { ids: new Set(), keys: new Set() };
  const written = await v1Turns(v1, same ? prefix : 0, size, held);
  if (written.size > 0) await appendUnheld(sessionId, lead, held, written);
  if (same) await truncate(v1, prefix);
  // Replaced, the v1 file is not the history the head names any more (a checkpoint holds places in that one): the v2
  // file goes on from none, as a restart's history leaves it, its turns appended above.
  else if (prefix !== undefined) await dropPrefix(sessionId);
  return same;
}

/** The v1 file's turns from `from` on, the last line of each; those before it are held. Its lines must add up to it. */
async function v1Turns(v1: string, from: number, size: number, held: Held): Promise<Map<string, JournalLine>> {
  const written = new Map<string, JournalLine>();
  let at = 0;
  await linesOf(v1, (raw) => {
    const line = JSON.parse(raw) as JournalLine;
    if (at < from) hold(held, line.id, line.turn); else written.set(journalLineId(line.turn), line);
    at += Buffer.byteLength(raw, 'utf8') + 1;
  });
  // A blank or CR-ended line counted short would put a written turn among the held ones.
  if (from > 0 && at !== size) throw new Error(`v1 journal ${v1}: its lines add up to ${at} of ${size} bytes`);
  return written;
}

/** Each turn of `written` the journal does not hold (its base and v2 file), appended whole. */
async function appendUnheld(sessionId: string, lead: Awaited<ReturnType<typeof leadOf>>, held: Held, written: Map<string, JournalLine>): Promise<void> {
  const own = (raw: string) => {
    const line = parseJournalLine(raw);
    if (line?.k !== 'turn') return;
    hold(held, line.key, decodeJournalTurn(line.turn) ?? { ...line.turn, items: [] });
  };
  if (lead?.base) await linesOf(baseFileOf(sessionId), own);
  await linesOf(fileOf(sessionId), own);
  for (const [key, line] of written) {
    if (!holds(held, line)) await appendLine(sessionId, { k: 'turn', key, at: line.at, turn: encodeJournalTurn(line.turn, false) });
  }
}

/** The v2 file with its head naming no v1 file, replaced as `switchToBase` replaces it (the checkpoint dropped first). */
async function dropPrefix(sessionId: string): Promise<void> {
  const file = fileOf(sessionId);
  const tmp = `${file}.prefix.tmp`;
  try {
    const output = await open(tmp, 'w');
    try {
      let head = true;
      for await (const raw of readAllLines(file)) {
        if (!raw.trim()) continue;
        const { prefix: _named, ...rest } = head ? JSON.parse(raw) as Extract<JournalV2Line, { k: 'head' }> : { prefix: undefined };
        await output.write(`${head ? JSON.stringify(rest) : raw}\n`);
        head = false;
      }
      await output.sync();
    } finally {
      await output.close();
    }
    await replaceJournal(sessionId, tmp);
  } finally {
    await rm(tmp, { force: true });
  }
}

/** The file has a line ending just before `offset`. */
function endsLineAt(file: string, offset: number): boolean {
  const fd = openSync(file, 'r');
  try {
    const byte = Buffer.alloc(1);
    return readSync(fd, byte, 0, 1, offset - 1) === 1 && byte[0] === 0x0a;
  } finally { closeSync(fd); }
}

/**
 * The v2 file goes on from the conversion (a `base` line after its head) in place of the v1 file, once
 * `verifyConversion` found the session folds the same both ways. Its lines are kept as they are, in a file that
 * replaces it (`replaceJournal`): checkpoints, stores and open folds hold places in the v1 file, and read the journal
 * again from its start. False: the v2 file no longer goes on from the v1 file as converted (a restart replaced it).
 */
export function switchToBase(sessionId: string, conversion: Conversion): Promise<boolean> {
  return queued(sessionId, async () => {
    const file = fileOf(sessionId);
    const lead = await leadOf(file);
    const from = lead?.head?.prefix;
    if (journalClosed(sessionId) || !from || lead.base || from.size !== conversion.size || !(await exists(conversion.base))) return false;
    const base: JournalV2Line = { k: 'base', file: basename(conversion.base), from };
    const tmp = `${file}.base.tmp`;
    try {
      const output = await open(tmp, 'w');
      try {
        let lines = 0;
        for await (const raw of readAllLines(file)) {
          if (!raw.trim()) continue;
          await output.write(`${raw}\n`);
          if ((lines += 1) === 1) await output.write(`${JSON.stringify(base)}\n`);
        }
        await output.sync();
      } finally {
        await output.close();
      }
      await replaceJournal(sessionId, tmp);
      // The rename on disk before `deleteV1` removes what the file went on from.
      await syncDirectory(root());
      return true;
    } finally {
      await rm(tmp, { force: true });
    }
  });
}

/** D3: the v1 file deleted once the v2 file goes on from its verified conversion instead (`switchToBase`), never before. */
export function deleteV1(sessionId: string): Promise<void> {
  return queued(sessionId, async () => {
    if (!(await leadOf(fileOf(sessionId)))?.base) throw new Error(`session ${sessionId}: its journal does not go on from a conversion; the v1 file is kept`);
    await rm(v1FileOf(sessionId), { force: true });
  });
}

/** A conversion that folded differently (`where`): the v1 file stays, the conversion goes, and it is not tried again. */
export function keepV1(sessionId: string, conversion: Conversion, where: string): Promise<void> {
  return queued(sessionId, async () => {
    await rm(conversion.base, { force: true });
    await mkdir(join(root(), CONVERT), { recursive: true });
    await writeFile(differsFileOf(sessionId), `${JSON.stringify({ at: new Date().toISOString(), where })}\n`, 'utf8');
  });
}

/** The sessions with a v1 journal file, which `journalConversion` converts or lets go. */
export async function journalsToConvert(): Promise<string[]> {
  return (await namesIn('')).flatMap((name) => /^([A-Za-z0-9_-]{1,128})\.jsonl$/.exec(name)?.[1] ?? []);
}

const exists = (file: string) => stat(file).then(() => true, async (error: unknown) => {
  if (await journalFileMissing(file, error)) return false;
  throw error;
});

/**
 * What was renamed in `dir` on disk. Windows cannot flush a folder (EPERM), and need not: NTFS logs renames and deletes in
 * the order they were made, so a later delete never reaches the disk without the rename before it.
 */
async function syncDirectory(dir: string): Promise<void> {
  if (process.platform === 'win32') return;
  const handle = await open(dir, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
}

/**
 * A turn the runtime committed, kept here as its host drew it: the journal is where what was drawn, and in which order,
 * is kept (what the agent wrote, the messages sent into the turn where they stood, gugu's own notices, an input the
 * agent keeps no record of, how the turn ended). An agent's record of the same turn (`src`) is read beside it,
 * for what the agent numbered (`resolveJournalTurn`) and what only the record holds (`foldJournal`); the turn as drawn
 * is held (`@@@held-turn-copy`) until the fold has read the record past it. A replay is history the runtime read back,
 * already here.
 */
export function journalCommittedTurn(event: { sessionId: string; providerId?: string; providerSessionId?: string; transcriptPath?: string; source: string; turn: TranscriptTurn }): Promise<void> {
  if (event.source === 'replay') return Promise.resolve();
  const { sessionId, turn } = event;
  return queued(sessionId, async () => {
    await commitTurn(sessionId, turn, recordSource(event.providerId, event.providerSessionId, event.transcriptPath));
    await rm(runningFileOf(sessionId, turn), { force: true });
  });
}

/** Inside the session's queue: the turn's line, and the turn held while its line refers to the record. */
async function commitTurn(sessionId: string, turn: TranscriptTurn, source: JournalSource | null): Promise<void> {
  // The journal is the turn as drawn, its terminals too (@@@one-fold: an ACP session's turns are the journal's; the
  // record only fills in what the journal lacks). A terminal ending after its turn is a revision of the turn, a line.
  // What an earlier line of it holds whole (a fill) stays whole: written as drawn, it would refer again to what the
  // record turned out not to hold (`@@@fill-kept`).
  const line = lineOf(turn, source ? await sourceSeq(sessionId, source, turn.startedAt ?? Date.now()) : null, await keptWhole(sessionId, journalLineId(turn)));
  await appendLine(sessionId, line);
  if (journalClosed(sessionId) || line.turn.items.every((element) => 'o' in element)) return;
  const file = heldFileOf(sessionId, line.key);
  await mkdir(join(root(), HELD), { recursive: true });
  await writeFile(`${file}.tmp`, JSON.stringify({ key: line.key, source, turn }), 'utf8');
  await rename(`${file}.tmp`, file);
  noteHeld(sessionId);
}

/**
 * @@@held-turn-copy - Row 5 of @@@turn-lifecycle. A committed turn whose line refers to its agent's record, as the runtime drew it, until the fold
 * has read the record past it: the record holds all it refers to (the copy goes), or not (what it lacks is written
 * again in the turn's line from this copy: `fillJournalTurn`, which the host does when the fold says so,
 * `journal-fill.ts`). Never read by the fold: what the record holds is the fold's alone to find. A record nothing more
 * will be read past (a new one is named, its runtime ended, or the host that held it did) lets its turns go whole
 * instead (`keepHeldWhole`).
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

/** At a host's start: the copies a host that ended left, whose runtimes ended with it, each kept whole. */
export async function keepLeftHeldTurnsWhole(): Promise<void> {
  for (const sessionId of new Set((await namesIn(HELD)).flatMap((name) => sessionOfCopy(name) ?? []))) {
    // One session's copies failing leaves the others' to be kept: each is said, with its session.
    await keepHeldTurnsWhole(sessionId).catch((error: unknown) => log.error('sessionJournal: the held turns an ended host left were not kept', { sessionId, error: String(error) }));
  }
}

/** A session whose runtime ended: its held turns kept whole (`keepHeldWhole`). */
export function keepHeldTurnsWhole(sessionId: string): Promise<void> {
  return queued(sessionId, () => keepHeldWhole(sessionId));
}

/**
 * Inside the session's queue: every turn the session holds written whole into its line (its record's `src` kept, so it
 * stays the record's turn), and its copy gone. For a record nothing more will be read past: no fold is asked. Each copy
 * on its own: one that fails is said and stays for the next time, and never stops a commit (`sourceSeq` calls this).
 */
async function keepHeldWhole(sessionId: string): Promise<void> {
  for (const name of await namesIn(HELD)) {
    if (sessionOfCopy(name) !== sessionId || !name.endsWith('.held')) continue;
    await keepCopyWhole(sessionId, name).catch((error: unknown) => log.error('sessionJournal: a held turn was not kept whole; its copy stays', { sessionId, file: name, error: String(error) }));
  }
}

async function keepCopyWhole(sessionId: string, name: string): Promise<void> {
  const file = join(root(), HELD, name);
  const raw = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (raw === null) return;
  const held = JSON.parse(raw) as { key: string; source?: JournalSource | null; turn: TranscriptTurn };
  const named = held.source ? namedOf(await sourcesOf(sessionId), held.source) : null;
  // A record the journal no longer names: a restart's history replaced the file (`keepHistoryAcrossRestart`), its
  // turns whole and by when they ran. This one goes with them.
  if (named === undefined) log.warn('sessionJournal: a held turn names a record its journal does not; kept whole by when it ran', { sessionId, key: held.key });
  await appendLine(sessionId, turnLine(held.key, held.turn.startedAt ?? Date.now(), encodeJournalTurn(held.turn, false), named?.seq ?? null));
  await rm(file, { force: true });
}

/** The line keys of the turns a session holds. */
export async function heldTurnKeys(sessionId: string): Promise<string[]> {
  const keys: string[] = [];
  for (const name of await namesIn(HELD)) {
    if (sessionOfCopy(name) !== sessionId) continue;
    const copy = join(root(), HELD, name);
    const raw = await readFile(copy, 'utf8').catch(async (error: unknown) => {
      if (await journalFileMissing(copy, error)) return null;
      throw error;
    });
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
    const raw = await readFile(file, 'utf8').catch(async (error: unknown) => {
      if (await journalFileMissing(file, error)) return null;
      throw error;
    });
    if (raw === null) return;
    // A copy held before it named its record (`source`) is written whole.
    const held = JSON.parse(raw) as { key: string; source?: JournalSource | null; turn: TranscriptTurn };
    // What an earlier fill of it wrote whole stays whole (`@@@fill-kept`).
    const whole = new Set([...await keptWhole(sessionId, key), ...refs]);
    await appendLine(sessionId, lineOf(held.turn, held.source ? await sourceSeq(sessionId, held.source, held.turn.startedAt ?? Date.now()) : null, whole));
    await rm(file, { force: true });
  });
}

/** A held turn the record holds all of: its copy goes. */
export function releaseHeldTurn(sessionId: string, key: string): Promise<void> {
  return queued(sessionId, () => rm(heldFileOf(sessionId, key), { force: true }));
}

async function namesIn(dir: string): Promise<string[]> {
  const path = join(root(), dir);
  return readdir(path).catch(async (error: unknown) => {
    if (await journalFileMissing(path, error)) return [] as string[];
    throw error;
  });
}

/**
 * @@@running-turn-copy - Row 2 of @@@turn-lifecycle. A late commit or revision may arrive after another turn has already written its copy.
 * Key both the atomic replacement and its removal by the same turn identity as the journal. A failed append leaves
 * that turn's last good copy recoverable even as the next turn streams.
 */
const RUNNING = 'running';
/** This run of the host: a running copy it wrote itself (`owner`) is not left from a crash. Renewed by each sweep. */
let runId = randomUUID();

function runningFileOf(sessionId: string, turn: TranscriptTurn): string {
  return join(root(), RUNNING, `${checked(sessionId)}.${digest(journalLineId(turn))}.running`);
}

/** `source`: the record the turn's references will be into (`recordSource`). */
export function keepRunningTurn(sessionId: string, source: JournalSource | null, turn: TranscriptTurn): Promise<void> {
  const owner = runId;
  return queued(sessionId, async () => {
    if (journalClosed(sessionId)) return;
    const file = runningFileOf(sessionId, turn);
    await mkdir(join(root(), RUNNING), { recursive: true });
    await writeFile(`${file}.tmp`, JSON.stringify({ at: Date.now(), source, turn, owner }), 'utf8');
    await rename(`${file}.tmp`, file);
  });
}

/** Inside the session queue. A crash after the append but before removal must never change a stop to an error. */
async function recoverRunningTurn(sessionId: string, file: string): Promise<boolean> {
  const raw = await readFile(file, 'utf8').catch(async (error: unknown) => {
    if (await journalFileMissing(file, error)) return null; // An earlier queued commit removed it.
    throw error;
  });
  if (raw === null) return false;
  // A copy of a session deleted since: dropped before anything of it is kept again (receipts, the journal).
  if (journalClosed(sessionId)) {
    await rm(file, { force: true });
    return false;
  }
  // A copy kept before it named its record (`source`) is committed whole.
  const left = JSON.parse(raw) as { at: number; source?: JournalSource | null; turn: TranscriptTurn; owner?: string };
  if (left.owner === runId) return false;
  const key = journalLineId(left.turn);
  let saved = false;
  await eachTurnLine(sessionId, (id, read) => { saved ||= id === key && read() !== null; });
  if (!saved) {
    const turn: TranscriptTurn = { ...left.turn, outcome: { kind: 'error', reason: 'process_closed' }, endedAt: left.at };
    keepNativePromptReceipts(sessionId, turn);
    await commitTurn(sessionId, turn, left.source ?? null);
  }
  await rm(file, { force: true });
  return !saved;
}

/** At boot or worker restart, recover only copies from before the sweep, including older <session>.json files. */
export async function commitLeftRunningTurns(): Promise<string[]> {
  runId = randomUUID();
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
