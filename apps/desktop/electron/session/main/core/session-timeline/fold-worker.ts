import { parentPort } from 'node:worker_threads';
import { foldRecord, type FoldReply, type FoldRequest } from './fold';
import { startable, type FoldJob, type FoldLane } from './fold-schedule';

const port = parentPort;
if (!port) throw new Error('The session timeline fold requires a worker thread');

/**
 * The folds asked for, started as `startable` allows (`fold-schedule.ts`). One session's folds run one at a time, each
 * with its checkpoint written before the next starts, which then goes on from it, reading only what the record grew
 * since. Two at once would each read the record whole, and each write would keep only its own generation of stored
 * turns, removing the other's: the checkpoint written last would name stored turns the first write removed.
 */
type Job = FoldJob & { id: number; request: FoldRequest };
const queued: Job[] = [];
const running: Job[] = [];

function startReady(): void {
  for (const job of startable(queued, running)) {
    queued.splice(queued.indexOf(job), 1);
    running.push(job);
    // A fold that throws past its own reply (its port gone) still frees its place, then rejects loudly.
    void fold(job.id, job.request).finally(() => {
      running.splice(running.indexOf(job), 1);
      startReady();
    });
  }
}

port.on('message', (message: { id: number; request: FoldRequest; lane: FoldLane }) => {
  queued.push({ id: message.id, request: message.request, lane: message.lane, session: message.request.checkpoint });
  startReady();
});

async function fold(id: number, request: FoldRequest): Promise<void> {
  const send = (reply: FoldReply) => port!.postMessage(reply);
  let write: () => Promise<void>;
  try {
    const folded = await foldRecord(request, (fileBytes, at) => send({ id, started: { fileBytes, at } }),
      warning => send({ id, warning: `${request.sessionId}: ${warning}` }));
    write = folded.write;
    send({ id, archive: folded.archive });
  } catch (error) {
    send({ id, error: { name: error instanceof Error ? error.name : 'Error', message: error instanceof Error ? error.message : String(error) } });
    return;
  }
  await write().catch((error: unknown) =>
    send({ id, warning: `checkpoint not written: ${error instanceof Error ? error.message : String(error)}` }));
}
