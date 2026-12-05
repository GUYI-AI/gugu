import { parentPort } from 'node:worker_threads';
import { openTrace } from '@gugu/session-core/session-record';
import { foldRecord, type FoldReply, type FoldRequest } from './fold';

const port = parentPort;
if (!port) throw new Error('The session timeline fold requires a worker thread');
/**
 * One fold of a session at a time, its checkpoint written before the next starts. The next then goes on from that
 * checkpoint, reading only what the record grew since. Two at once would each read the record whole, and each write
 * would keep only its own generation of stored turns, removing the other's: the checkpoint written last would name
 * stored turns the first write removed.
 */
const folding = new Map<string, Promise<void>>();

port.on('message', (message: { id: number; request: FoldRequest }) => {
  const file = message.request.checkpoint;
  const done = (folding.get(file) ?? Promise.resolve()).then(() => fold(message.id, message.request));
  folding.set(file, done);
  void done.then(() => { if (folding.get(file) === done) folding.delete(file); });
});

async function fold(id: number, request: FoldRequest): Promise<void> {
  const send = (reply: FoldReply) => port!.postMessage(reply);
  let write: () => Promise<void>;
  try {
    const folded = await foldRecord(request, (fileBytes, at) => send({ id, started: { fileBytes, at } }),
      warning => send({ id, warning: `${request.sessionId}: ${warning}` }));
    write = folded.write;
    const postAt = Date.now();
    send({ id, archive: folded.archive });
    send({ id, warning: `openTrace ${JSON.stringify({ where: 'fold-worker', sessionId: request.sessionId, postedAt: postAt, ...openTrace.drain() })}` });
  } catch (error) {
    send({ id, error: { name: error instanceof Error ? error.name : 'Error', message: error instanceof Error ? error.message : String(error) } });
    return;
  }
  await write().catch((error: unknown) =>
    send({ id, warning: `checkpoint not written: ${error instanceof Error ? error.message : String(error)}` }));
}
