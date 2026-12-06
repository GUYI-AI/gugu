import Database from 'better-sqlite3';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import type { GuguToolSpelling, TranscriptTurn } from '@gugu/session-core/acp';
import { createSessionRecordSource, createSessionTimeline, emptyRecordSource, type SessionRecordLocator, type TimelineArchive } from '@gugu/session-core/session-record';
import type { HostTurnEnd } from '@gugu/session-core/session-record/host-turn-end';
import { createTurnStore } from '../session-timeline/turn-store';
import { createSessionIndexStore, openSessionIndex, readIndexState } from './store';

export type IndexSource = {
  locator: SessionRecordLocator | null;
  journal: SessionRecordLocator | null;
  /** How Gugu's tools are spelled in this session (`toolSpellingFor`). */
  toolSpelling: GuguToolSpelling;
  hostEnds?: readonly HostTurnEnd[];
  /** The record as the fold thread last folded it, and its turn store: the index reads on from there. */
  folded?: { archive: TimelineArchive; turns: string };
};

export type IndexCommand =
  | { kind: 'ready' }
  | { kind: 'read'; sessionId: string; source: IndexSource; force?: boolean; backfill?: boolean; respectRetry?: boolean; check?: boolean }
  | { kind: 'delete'; sessionId: string }
  | { kind: 'update'; sessionId: string; turns: TranscriptTurn[]; removed: string[] };

/** `stale` answers a `check`: the record changed since it was indexed, and nothing was read. */
export type IndexReply = { id: number; result: 'ready' | 'indexed' | 'unchanged' | 'missing' | 'stale' } | { id: number; error: string; name: string };

if (!parentPort) throw new Error('Session indexing must run in a worker');
const port = parentPort;
const database = (workerData as { database: string }).database;
const index = openSessionIndex(database);
const sessions = new Database(database, { readonly: true, timeout: 0 });
const active = sessions.prepare(`SELECT 1 FROM sessions s JOIN projects p ON p.id = s.project_id
  WHERE s.id = ? AND s.archived_at IS NULL AND p.workspace_provider = 'local'`);
const store = createSessionIndexStore(index);
const retryDelay = 24 * 60 * 60 * 1000;

async function read(job: Extract<IndexCommand, { kind: 'read' }>) {
  const { sessionId, source: { locator, journal, hostEnds, folded, toolSpelling } } = job;
  if (job.backfill && !active.get(sessionId)) return 'unchanged';
  const previous = readIndexState(index, sessionId);
  if (job.respectRetry && previous?.retry_at && previous.retry_at > Date.now()) return 'missing';
  const own = locator ?? journal;
  if (!own) return 'unchanged';
  // From the fold's archive the record is read on from its resume point, as the fold reads it; a snapshot reads it whole.
  const source = locator ? createSessionRecordSource(locator, folded ? undefined : { readMode: 'snapshot' }) : emptyRecordSource(own);
  const journalSource = journal ? createSessionRecordSource(journal, { readMode: 'snapshot' }) : undefined;
  const stamp = async () => {
    const [native, extra] = await Promise.all([source.stamp?.(), journalSource?.stamp?.()]);
    return (!locator || native) ? JSON.stringify([native, extra, hostEnds]) : null;
  };
  try {
    const before = await stamp();
    if (!job.force && before && before === previous?.stamp) return 'unchanged';
    if (job.check) return 'stale';
    // Read on from the fold's archive and turn store. With none (a journal only, or the fold failed), settled turns
    // go to a store of this read's own: either way the index holds one page at a time, not the conversation.
    const ownTurns = folded ? null : await mkdtemp(join(tmpdir(), 'gugu-index-turns-'));
    try {
      const timeline = await createSessionTimeline(source, {
        sessionId,
        toolSpelling,
        turnStore: createTurnStore(folded?.turns ?? ownTurns!),
        ...(folded ? { archive: folded.archive } : {}),
        ...(journalSource ? { journal: journalSource } : {}),
        ...(hostEnds ? { hostTurnEnds: { read: () => hostEnds, subscribe: () => () => {} } } : {}),
      });
      try {
        const kept = await store.replace(sessionId, timeline.pages());
        const after = await stamp();
        if (job.backfill && !active.get(sessionId)) return 'unchanged';
        store.finish(sessionId, kept, before === after ? before : null);
      } finally {
        timeline.dispose();
      }
    } finally {
      if (ownTurns) await rm(ownTurns, { recursive: true, force: true });
    }
    return 'indexed';
  } catch (error) {
    if (!(error instanceof Error) || error.name !== 'SessionRecordNotFoundError') throw error;
    store.failed(sessionId, Date.now() + retryDelay);

    if (job.backfill) return 'missing';
    throw error;
  }
}

let pending = Promise.resolve();
port.on('message', ({ id, command }: { id: number; command: IndexCommand }) => {
  pending = pending.then(async () => {
    try {
      if (command.kind === 'ready') port.postMessage({ id, result: 'ready' } satisfies IndexReply);
      else if (command.kind === 'read') port.postMessage({ id, result: await read(command) } satisfies IndexReply);
      else {
        if (command.kind === 'delete') store.drop(command.sessionId);
        else if (active.get(command.sessionId)) store.update(command.sessionId, command.turns, command.removed);
        port.postMessage({ id, result: 'indexed' } satisfies IndexReply);
      }
    } catch (error) {
      port.postMessage({ id, error: String(error), name: error instanceof Error ? error.name : 'Error' } satisfies IndexReply);
    }
  });
});
