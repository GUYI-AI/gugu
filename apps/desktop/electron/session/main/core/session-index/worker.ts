import Database from 'better-sqlite3';
import { parentPort, workerData } from 'node:worker_threads';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import type { SessionRecordLocator } from '@gugu/session-core/session-record';
import { DISPLAY_PAGE_TURNS, type DisplayStore } from '@gugu/session-core/session-record/display-contract';
import type { HostTurnEnd } from '@gugu/session-core/session-record/host-turn-end';
import type { DisplayRepairPosition } from '../session-timeline/display-repair';
import { displayPromptLookup } from '../session-timeline/display-prompt-receipts';
import { displayTurnWithReceipts } from '../session-timeline/display-receipt-view';
import { openReadableSessionDisplay } from '../session-timeline/display-journal-reader';
import { createSessionIndexStore, openSessionIndex, readIndexState } from './store';

export type IndexSource = {
  locator: SessionRecordLocator | null;
  journal: SessionRecordLocator | null;
  hostEnds?: readonly HostTurnEnd[];
};

export type IndexCommand =
  | { kind: 'ready' }
  | { kind: 'read'; sessionId: string; force?: boolean; backfill?: boolean; respectRetry?: boolean; receipts?: readonly string[] }
  | { kind: 'delete'; sessionId: string }
  | { kind: 'update'; sessionId: string; turns: TranscriptTurn[]; removed: string[] };

export type IndexReply =
  | { id: number; result: 'ready' | 'indexed' | 'unchanged' | 'missing' }
  | { id: number; prepare: true; repair?: DisplayRepairPosition }
  | { id: number; error: string; name: string };

export type IndexPreparation = { id: number } & (
  | { prepared: { userData: string } | null }
  | { error: string; name: string }
);

if (!parentPort) throw new Error('Session indexing must run in a worker');
const port = parentPort;
const database = (workerData as { database: string }).database;
const index = openSessionIndex(database);
const sessions = new Database(database, { readonly: true, timeout: 0 });
const active = sessions.prepare(`SELECT 1 FROM sessions s JOIN projects p ON p.id = s.project_id
  WHERE s.id = ? AND s.archived_at IS NULL AND p.workspace_provider = 'local'`);
const present = sessions.prepare('SELECT 1 FROM sessions WHERE id = ?');
const store = createSessionIndexStore(index);
const retryDelay = 24 * 60 * 60 * 1000;
const preparations = new Map<number, (reply: IndexPreparation) => void>();

async function prepare(id: number, repair?: DisplayRepairPosition) {
  const reply = await new Promise<IndexPreparation>(resolve => {
    preparations.set(id, resolve);
    port.postMessage({ id, prepare: true, ...(repair ? { repair } : {}) } satisfies IndexReply);
  }).finally(() => preparations.delete(id));
  if ('error' in reply) throw Object.assign(new Error(reply.error), { name: reply.name });
  return reply.prepared;
}

async function* projectedPages(display: DisplayStore, sessionId: string, stillHere: () => boolean): AsyncIterable<readonly TranscriptTurn[]> {
  const lookup = displayPromptLookup(sessions, sessionId);
  for await (const page of display.scan({ batchSize: DISPLAY_PAGE_TURNS })) {
    if (!stillHere()) return;
    yield page.map(row => displayTurnWithReceipts(row, lookup).turn);
  }
}

type ReadJob = Extract<IndexCommand, { kind: 'read' }>;

async function replaceDisplayIndex(display: DisplayStore, job: ReadJob, priorStamp: string | null | undefined,
  stillHere: () => boolean): Promise<boolean> {
  const { sessionId } = job;
  const before = await display.head();
  if (!before) throw new Error('The prepared session display is unavailable');
  const stamp = JSON.stringify(['display', before.epoch, before.generation]);
  if (!job.force && stamp === priorStamp) return false;
  return store.replace(sessionId, projectedPages(display, sessionId, stillHere), async () => {
    const after = await display.head();
    if (!stillHere()) return null;
    return { stamp: after?.generation === before.generation && after.epoch === before.epoch ? stamp : null };
  });
}

async function refreshDisplayReceipts(display: DisplayStore, job: ReadJob, stillHere: () => boolean): Promise<boolean> {
  const lookup = displayPromptLookup(sessions, job.sessionId);
  for (const digest of job.receipts ?? []) {
    for await (const rows of display.scan({ batchSize: DISPLAY_PAGE_TURNS, itemIdentity: `receipt:${digest}` })) {
      if (!stillHere()) return false;
      store.refresh(job.sessionId, rows.map(row => displayTurnWithReceipts(row, lookup).turn));
    }
  }
  return true;
}

async function read(id: number, job: ReadJob) {
  const { sessionId } = job;
  const session = job.backfill ? active : present;
  const stillHere = () => Boolean(session.get(sessionId));
  if (!stillHere()) return 'unchanged';
  const previous = readIndexState(index, sessionId);
  if (job.respectRetry && previous?.retry_at && previous.retry_at > Date.now()) return 'missing';
  if (job.receipts && (!previous || previous.retry_at !== null)) return 'unchanged';
  try {
    const prepared = await prepare(id);
    if (!prepared || !stillHere()) return 'unchanged';
    const display = await openReadableSessionDisplay(prepared.userData, sessionId, async failure => {
      if (!stillHere()) throw failure;
      const { segment, generation, upgrade } = failure;
      const repaired = await prepare(id, { segment, generation, ...(upgrade ? { upgrade } : {}) });
      if (!repaired) throw failure;
    });
    try {
      const published = job.receipts
        ? await refreshDisplayReceipts(display, job, stillHere)
        : await replaceDisplayIndex(display, job, previous?.stamp, stillHere);
      return published ? 'indexed' : 'unchanged';
    } finally {
      await display.close();
    }
  } catch (error) {
    if (!stillHere()) return 'unchanged';
    if (!(error instanceof Error) || error.name !== 'SessionRecordNotFoundError') throw error;
    store.failed(sessionId, Date.now() + retryDelay);

    if (job.backfill) return 'missing';
    throw error;
  }
}

let pending = Promise.resolve();
port.on('message', (message: { id: number; command: IndexCommand } | IndexPreparation) => {
  if (!('command' in message)) {
    preparations.get(message.id)?.(message);
    return;
  }
  const { id, command } = message;
  pending = pending.then(async () => {
    try {
      if (command.kind === 'ready') port.postMessage({ id, result: 'ready' } satisfies IndexReply);
      else if (command.kind === 'read') port.postMessage({ id, result: await read(id, command) } satisfies IndexReply);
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
