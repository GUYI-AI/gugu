import Database from 'better-sqlite3';
import { join } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import { createSessionRecordSource, TurnFold, type SessionRecordLocator } from '@gugu/session-core/session-record';
import type { HostTurnEnd } from '@gugu/session-core/session-record/host-turn-end';
import { readCheckpoint } from '../session-timeline/fold';
import type { RecordPlace } from '../session-timeline/record-place';
import { TurnDirectory } from '../session-timeline/turn-directory';
import { readTurnLines } from '../session-timeline/turn-store';
import { createSessionIndexStore, openSessionIndex, readIndexState } from './store';

export type IndexSource = {
  locator: SessionRecordLocator | null;
  /** Where the records the journal names are (an ACP session: `placeRow`); only the fold reads them. */
  place?: RecordPlace;
  journal: SessionRecordLocator | null;
  hostEnds?: readonly HostTurnEnd[];
  /**
   * The session as the fold process folded it just now (@@@one-fold): its checkpoint and turn store, which is all the
   * index reads. `failure`: the fold could not read the record, as a read here would not have.
   */
  folded?: { checkpoint: string; turns: string; failure?: { name: string; message: string } };
};

export type IndexCommand =
  | { kind: 'ready' }
  | { kind: 'read'; sessionId: string; source: IndexSource; force?: boolean; backfill?: boolean; respectRetry?: boolean; check?: boolean }
  | { kind: 'delete'; sessionId: string }
  | { kind: 'update'; sessionId: string; turns: TranscriptTurn[]; removed: string[]; complete: boolean };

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
  const { sessionId, source: { locator, journal, hostEnds, folded } } = job;
  if (job.backfill && !active.get(sessionId)) return 'unchanged';
  const previous = readIndexState(index, sessionId);
  if (job.respectRetry && previous?.retry_at && previous.retry_at > Date.now()) return 'missing';
  if (!locator && !journal) return 'unchanged';
  // The sources are only asked whether they changed (their stamp): their turns are read from the fold's store.
  const source = locator ? createSessionRecordSource(locator, { readMode: 'snapshot' }) : null;
  const journalSource = journal ? createSessionRecordSource(journal, { readMode: 'snapshot' }) : null;
  const stamp = async () => {
    const [native, extra] = await Promise.all([source?.stamp?.(), journalSource?.stamp?.()]);
    return (!locator || native) ? JSON.stringify([native, extra, hostEnds]) : null;
  };
  try {
    const before = await stamp();
    if (!job.force && before && before === previous?.stamp) return 'unchanged';
    if (job.check) return 'stale';
    if (!folded) throw new Error(`session ${sessionId}: indexed only as the fold process folds it, and it was not folded`);
    if (folded.failure) throw Object.assign(new Error(folded.failure.message), { name: folded.failure.name });
    const checkpoint = await readCheckpoint(folded.checkpoint);
    if (!checkpoint) throw new Error(`session ${sessionId}: the fold wrote no checkpoint`);
    const { generation, count } = checkpoint.stored;
    await store.follow(sessionId, {
      generation,
      directory: count > 0 ? new TurnDirectory(join(folded.turns, generation)) : null,
      read: (spans) => readTurnLines(folded.turns, generation, spans),
      tail: TurnFold.checkpointTail(checkpoint, { sessionId, ...(hostEnds ? { hostTurnEnds: () => hostEnds } : {}) }),
    });
    const after = await stamp();
    if (job.backfill && !active.get(sessionId)) return 'unchanged';
    store.mark(sessionId, before === after ? before : null);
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
        else if (active.get(command.sessionId)) {
          if (command.complete) store.only(command.sessionId, command.turns);
          else store.update(command.sessionId, command.turns, command.removed);
        }
        port.postMessage({ id, result: 'indexed' } satisfies IndexReply);
      }
    } catch (error) {
      port.postMessage({ id, error: String(error), name: error instanceof Error ? error.name : 'Error' } satisfies IndexReply);
    }
  });
});
