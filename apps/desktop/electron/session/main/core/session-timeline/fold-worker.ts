import { parentPort, workerData } from 'node:worker_threads';
import { createDisplayMaintenance } from './display-maintenance';
import { prepareDisplayRepair, prepareSessionDisplay, type FoldJob, type FoldReply, type FoldWorkerMessage } from './fold';

const port = parentPort;
if (!port) throw new Error('The session timeline processing requires a worker thread');

if (workerData?.displayMaintenance === true) {
  const maintain = createDisplayMaintenance((session, error) => port.postMessage({ maintenance: session, error: String(error) }));
  port.on('message', (message: FoldWorkerMessage) => {
    if ('maintenance' in message) maintain(message.maintenance);
  });
} else {
  port.on('message', (message: FoldWorkerMessage) => {
    if (!('maintenance' in message)) void prepare(message);
  });
}

async function prepare({ id, request, repair }: FoldJob): Promise<void> {
  const send = (reply: FoldReply) => port!.postMessage(reply);
  try {
    const head = repair
      ? await prepareDisplayRepair(request, repair)
      : await prepareSessionDisplay(request, fileBytes => send({ id, started: { fileBytes, at: Date.now() } }));
    send({ id, head });
  } catch (error) {
    send({ id, error: describeError(error, repair !== undefined) });
  } finally {
    port!.postMessage({ maintenance: { userData: request.userData, sessionId: request.sessionId } });
  }
}

function describeError(error: unknown, repair: boolean): { name: string; message: string } {
  if (!(error instanceof Error)) return { name: 'Error', message: String(error) };
  const cause = repair && error.cause instanceof Error ? `: ${error.cause.message}` : '';
  return { name: error.name, message: error.message + cause };
}
