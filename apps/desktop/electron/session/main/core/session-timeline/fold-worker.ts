import { parentPort } from 'node:worker_threads';
import { foldRecord, TURNS_PER_MESSAGE, type FoldAck, type FoldReply, type FoldRequest } from './fold';

const port = parentPort;
if (!port) throw new Error('The session timeline fold requires a worker thread');
/** The slice of the running fold waiting for the main thread to take the one before. */
let ack: (() => void) | null = null;

// One fold at a time (fold-client.ts): the thread's heap belongs to that fold until `done`.
port.on('message', (message: { id: number; request: FoldRequest } | FoldAck) => {
  if ('ack' in message) { const taken = ack; ack = null; taken?.(); return; }
  void fold(message.id, message.request).finally(() => port.postMessage({ id: message.id, done: true } satisfies FoldReply));
});

const taken = () => new Promise<void>((resolve) => { ack = resolve; });

async function fold(id: number, request: FoldRequest): Promise<void> {
  const send = (reply: FoldReply) => port!.postMessage(reply);
  let write: () => Promise<void>;
  try {
    const folded = await foldRecord(request, fileBytes => send({ id, started: { fileBytes, at: Date.now() } }));
    write = folded.write;
    const archive = folded.archive;
    if (!archive) {
      send({ id, archive: null });
    } else {
      // The turns go over in slices: one message is deserialized on the main thread in one go.
      const { committed } = archive.parser.transcript;
      let next = taken();
      send({ id, head: { ...archive, parser: { ...archive.parser, transcript: { ...archive.parser.transcript, committed: [] } } }, turns: committed.length });
      for (let from = 0; from < committed.length; from += TURNS_PER_MESSAGE) {
        await next;
        next = taken();
        send({ id, turns: committed.slice(from, from + TURNS_PER_MESSAGE) });
      }
      ack = null;
    }
  } catch (error) {
    send({ id, error: { name: error instanceof Error ? error.name : 'Error', message: error instanceof Error ? error.message : String(error) } });
    return;
  }
  // The client runs one fold per checkpoint file at a time, so this thread is its only writer now.
  await write().catch((error: unknown) =>
    send({ id, warning: `checkpoint not written: ${error instanceof Error ? error.message : String(error)}` }));
}
