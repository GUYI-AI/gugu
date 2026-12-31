import { parentPort, workerData } from 'node:worker_threads';
import { unpackBundle } from './unpack-bundle';

const { bytes, dir, maxEntries } = workerData as { bytes: Uint8Array; dir: string; maxEntries: number };

// A failure is left unhandled: it reaches the starter as the worker's 'error'.
void unpackBundle(bytes, dir, maxEntries).then(() => parentPort?.postMessage('done'));
