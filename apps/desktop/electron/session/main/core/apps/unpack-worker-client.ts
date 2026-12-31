import { startDesktopWorker } from '../../worker-manifest';

/**
 * `unpackBundle` off the main thread: a skill folder of thousands of files takes seconds to write, and JSZip reads its
 * directory in one synchronous step.
 */
export function unpackInWorker(bytes: Uint8Array, dir: string, maxEntries: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const worker = startDesktopWorker('unpack-bundle', { workerData: { bytes, dir, maxEntries } });
    let done = false;
    worker.once('message', () => { done = true; resolve(); });
    worker.once('error', reject);
    worker.once('exit', (code) => { if (!done) reject(new Error(`Unpacking stopped without a result (${code})`)); });
  });
}
