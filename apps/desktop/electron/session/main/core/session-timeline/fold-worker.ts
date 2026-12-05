import { parentPort } from 'node:worker_threads';
import { foldRecord, type FoldReply, type FoldRequest } from './fold';

const port = parentPort;
if (!port) throw new Error('The session timeline fold requires a worker thread');
/** One checkpoint file is written by one fold at a time. */
const writing = new Map<string, Promise<void>>();

port.on('message', (message: { id: number; request: FoldRequest }) => void fold(message.id, message.request));

async function fold(id: number, request: FoldRequest): Promise<void> {
  const send = (reply: FoldReply) => port!.postMessage(reply);
  let write: () => Promise<void>;
  try {
    const folded = await foldRecord(request, fileBytes => send({ id, started: { fileBytes, at: Date.now() } }));
    write = folded.write;
    send({ id, archive: folded.archive });
  } catch (error) {
    send({ id, error: { name: error instanceof Error ? error.name : 'Error', message: error instanceof Error ? error.message : String(error) } });
    return;
  }
  const file = request.checkpoint;
  const done = (writing.get(file) ?? Promise.resolve()).then(write).catch((error: unknown) =>
    send({ id, warning: `checkpoint not written: ${error instanceof Error ? error.message : String(error)}` }));
  writing.set(file, done);
  await done;
  if (writing.get(file) === done) writing.delete(file);
}
