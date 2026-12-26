import { lstatSync, statSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { withoutRetiredNotices } from '../../acp/models/turns/session-notice';
import type { TranscriptTurn } from '../../acp/models/turns/turn';
import type { JournalRecord, RecordEntry, SessionRecordLocator, SessionRecordSource } from '../contract';
import { isFile } from './find-file';
import { decodeJournalTurn, parseJournalLine, type JournalV2Line } from '../journal-v2';
import { createJsonlTailSource } from './jsonl-tail-source';
import type { LineSink } from './jsonl-lines';
import { TailReader } from './tail-reader';
import { SessionRecordNotFoundError, type JournalSegment, type SessionRecordSourceOptions } from './shared';

/**
 * Gugu's own journal of a session: what no agent record holds. `<root>/<session id>.v2.jsonl` (`journal-v2.ts`): its
 * turns hold gugu's own items whole and refer to the agent's transcript for the rest; it goes on from the session's v1
 * file, `<root>/<session id>.jsonl`, which held one whole turn per line, as drawn: `{ id, at, turn }`, or from that
 * file converted to v2 lines (`<root>/<session id>.v2base.jsonl`, named by its `base` line).
 * `providerSessionId` is gugu's session id. A turn's `src`: the record its references are into (`journal-v2.ts`).
 *
 * It is read like any record (the same tail reader); its turns come already folded (`RecordEntry.committed`), and the
 * timeline places them among the record's turns by when they started (`foldJournal`).
 */
export type JournalLine = { id: string; at: number; turn: TranscriptTurn };

export function createGuguJournalSource(locator: SessionRecordLocator, options?: SessionRecordSourceOptions): SessionRecordSource {
  return createJsonlTailSource<null>(locator, options, {
    name: 'gugu',
    // Which number a change bumps: `turn-fold.ts` @@@version-knobs.
    // 3: read the journal's own background command completions again, including old done: shells.
    resumeVersion: 3,
    committedLines: true,
    // A session's v2 file is made beside its v1 file on the first write after an upgrade: catching up finds it there.
    continuesElsewhere: true,
    resolve: () => resolveJournal(locator),
    // @@@journal-v2 - a v2 journal goes on from the history before it: the v1 journal it was started beside, as long as
    // it was when the v2 file was made (`head.prefix`), or that history converted (`base`). Neither is written again.
    prefixes: (path) => journalPrefixes(path, options?.journalBase),
    initial: () => null,
    decode: (line) => {
      const entries = 'k' in line ? decodeV2(line as JournalV2Line) : decodeV1(line);
      const segment = options?.journalSegment;
      return segment && entries ? entries.filter((entry) => inSegment(entry, segment)) : entries;
    },
  });
}

function inSegment(entry: RecordEntry, segment: JournalSegment): boolean {
  if (entry.record) return true;
  // A later record's turn is told (`TurnFoldDeps.onNextRecord`); an earlier one's is not this record's.
  if (entry.src !== undefined) return entry.src >= segment.src;
  const at = entry.committed?.startedAt ?? entry.at ?? 0;
  return (segment.from === null || at >= segment.from) && (segment.until === null || at < segment.until);
}

function decodeV1(line: Record<string, unknown>): RecordEntry[] | null {
  if (typeof line.id !== 'string' || typeof line.at !== 'number' || !line.turn || typeof line.turn !== 'object') return null;
  return committedEntry(line.id, line.at, line.turn as TranscriptTurn);
}

function decodeV2(line: JournalV2Line): RecordEntry[] | null {
  switch (line.k) {
    case 'turn': {
      if (typeof line.key !== 'string' || typeof line.at !== 'number' || !line.turn || !Array.isArray(line.turn.items)) return null;
      const turn = decodeJournalTurn(line.turn);
      return turn ? committedEntry(line.key, line.at, turn, line.src) : null;
    }
    case 'revert':
      if (typeof line.anchor !== 'string' || typeof line.at !== 'number') return null;
      return [{ key: `gugu-revert:${line.at}:${line.anchor}`, at: line.at, revert: { anchor: line.anchor, startedAt: line.startedAt ?? null } }];
    case 'source':
      if (typeof line.seq !== 'number' || typeof line.at !== 'number' || typeof line.providerSessionId !== 'string') return null;
      return [{ key: `gugu-source:${line.seq}`, at: line.at,
        record: { seq: line.seq, at: line.at, providerSessionId: line.providerSessionId, ...(line.path ? { path: line.path } : {}) } }];
    case 'head':
    case 'base':
      return [];
    default:
      return null;
  }
}

function committedEntry(id: string, at: number, turn: TranscriptTurn, src?: number): RecordEntry[] | null {
  // A notice the host no longer writes is dropped here (RETIRED_SESSION_NOTICE_CODES); a turn that held only such notices is gone.
  const items = withoutRetiredNotices(turn.items ?? []);
  if (items !== turn.items && items.length === 0) return null;
  // A named turn keeps its own id, as every record's copy of it does (@@@turn-identity in the reducer): the running
  // turn, its settled copy and an owner notification sent from it all name it so. Only a counted id restarts with
  // the runtime, so an unnamed turn goes by its line id (`<id>@<start>`).
  const named = turn.referenceId !== undefined ? turn.id : id;
  return [{ key: `gugu:${id}`, at, committed: { ...turn, items: [...items], id: named }, ...(src !== undefined ? { src } : {}) }];
}

/** The lines of a journal file's first `size` bytes, each with where it starts there, read as the source reads its prefix. */
export async function readJournalPrefix(path: string, size: number, take: LineSink): Promise<void> {
  const reader = new TailReader(path, 0, { onLines: () => {}, onRestart: () => {} }, () => {});
  try { await reader.readPrefix(size, take); } finally { reader.stop(); }
}

/**
 * The records a journal names (its `source` lines), in their order: read in the fold process, once, by a fold with no
 * checkpoint (a checkpoint keeps them, `FoldCheckpoint.records`). Only a v2 file names records.
 */
export async function journalRecordsIn(locator: SessionRecordLocator): Promise<JournalRecord[]> {
  const path = await resolveJournal(locator);
  const named = new Map<number, JournalRecord>();
  if (!path.endsWith('.v2.jsonl') || !(await isFile(path))) return [];
  await readJournalPrefix(path, (await stat(path)).size, (lines) => {
    for (const raw of lines) {
      // A path learned later is that seq's line again: the last one says it.
      const line = raw.startsWith('{"k":"source"') ? parseJournalLine(raw) : null;
      const record = line ? decodeV2(line)?.[0]?.record : undefined;
      if (record) named.set(record.seq, record);
    }
  });
  return [...named.values()].sort((a, b) => a.seq - b.seq);
}

/** The v2 journal file of a session, beside its v1 file. */
export function journalV2Name(sessionId: string): string {
  return `${sessionId}.v2.jsonl`;
}

/**
 * A journal file a link on the way to it cannot reach (`unreachableLink`): its disk is not connected. Readers are told
 * the link (`link`), the session's own path, to say where to look (timeline-entries `journal_unreachable`).
 */
export class JournalUnreachableError extends Error {
  override readonly name = 'JournalUnreachableError';
  constructor(readonly path: string, readonly link: string) {
    super(`The session's journal ${path} cannot be reached: ${link} links to a place that is not there; is the disk it is on connected? Nothing was changed: the session opens once it is back.`);
  }
}

/**
 * @@@unreachable-journal - Whether `error`, met reading a journal file at `path`, says the file is not there. A path
 * through a link whose target cannot be reached (the file, or a folder above it, moved to a disk not connected) is not
 * "not there": nothing may be made, read past or deleted in its place, so it throws.
 */
export async function journalFileMissing(path: string, error: unknown): Promise<boolean> {
  if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') return false;
  const link = unreachableLink(path);
  if (link !== null) {
    throw new JournalUnreachableError(path, link);
  }
  return true;
}

/** The link on the way to `path` (itself, or the nearest folder above it that is there) whose target is not there. */
export function unreachableLink(path: string): string | null {
  for (let at = path; ; at = dirname(at)) {
    const entry = (() => { try { return lstatSync(at); } catch { return null; } })();
    if (!entry) {
      if (dirname(at) === at) return null;
      continue;
    }
    if (!entry.isSymbolicLink()) return null;
    try { statSync(at); return null; } catch { return at; }
  }
}

/** The history a v2 journal goes on from: its `base` line's file, else the v1 file its head names, as long as it was. */
async function journalPrefixes(path: string, base?: string): Promise<{ path: string; endByteOffset: number }[]> {
  if (!path.endsWith('.v2.jsonl')) return [];
  if (base !== undefined) return [{ path: base, endByteOffset: (await stat(base)).size }];
  const [head, second] = await leadingLines(path, 2);
  if (second?.k === 'base') {
    const file = join(dirname(path), basename(second.file));
    return [{ path: file, endByteOffset: (await stat(file)).size }];
  }
  const prefix = head?.k === 'head' ? head.prefix : undefined;
  if (!prefix) return [];
  const v1 = join(dirname(path), basename(prefix.v1));
  if (await isFile(v1)) return [{ path: v1, endByteOffset: prefix.size }];
  // Gone (a restart's history replaced it, `journalConversion`): nothing to go on from. Out of reach: thrown.
  await stat(v1).catch(async (error: unknown) => { if (!(await journalFileMissing(v1, error))) throw error; });
  return [];
}

/** The first `count` lines of a file, as far as its first 64 KiB hold them (a head and a base line are small). */
async function leadingLines(path: string, count: number): Promise<JournalV2Line[]> {
  const file = await open(path, 'r').catch(() => null);
  if (!file) return [];
  try {
    const chunk = Buffer.alloc(64 * 1024);
    const { bytesRead } = await file.read(chunk, 0, chunk.length, 0);
    const lines: JournalV2Line[] = [];
    let from = 0;
    while (lines.length < count) {
      const end = chunk.subarray(0, bytesRead).indexOf(0x0a, from);
      if (end < 0) break;
      try { lines.push(JSON.parse(chunk.subarray(from, end).toString('utf8')) as JournalV2Line); } catch { break; }
      from = end + 1;
    }
    return lines;
  } finally {
    await file.close();
  }
}

async function resolveJournal(locator: SessionRecordLocator): Promise<string> {
  // The v2 file when there is one (it goes on from the v1 file, `journalPrefixes`), else the v1 file.
  const paths = locator.roots.flatMap((root) => [join(root, journalV2Name(locator.providerSessionId)), join(root, `${locator.providerSessionId}.jsonl`)]);
  for (const path of paths) {
    if (await isFile(path)) return path;
  }
  // A missing journal has no prefix left. TailReader starts at zero and follows the v1 file when it appears; a v2 file
  // made instead is found by catching up (`continuesElsewhere`).
  if (paths[1]) return paths[1];
  throw new SessionRecordNotFoundError(`no gugu journal: sessionId=${locator.providerSessionId}`, paths);
}
