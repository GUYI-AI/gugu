import { Worker } from 'node:worker_threads';
import { it } from 'vitest';

// Changing process.platform during registry import also affects dependencies cached by the test runner.
// Use a separate module cache for each platform so those dependencies don't leak into other tests.
it.each(['win32', 'darwin', 'linux'] as const)('every agent plugin descriptor is valid on %s', (platform) =>
  new Promise<void>((resolve, reject) => {
    const worker = new Worker(new URL('./registry-platforms.fixture.mts', import.meta.url), {
      execArgv: ['--import', 'tsx'],
      workerData: platform,
    });
    worker.once('error', reject);
    worker.once('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Agent registry validation on ${platform} exited with code ${code}`));
    });
  }),
);
