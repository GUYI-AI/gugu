import { Worker } from 'node:worker_threads'
import { vi } from 'vitest'

// Programs start in a worker thread whose file only the build makes. Tests start the same source file: node runs it as it is.
const source = new URL('../../apps/desktop/electron/foundation/run-program-worker.ts', import.meta.url)
vi.mock('../../apps/desktop/electron/foundation/desktop-worker', async (original) => {
  const real = await original<typeof import('../../apps/desktop/electron/foundation/desktop-worker')>()
  return { ...real, startDesktopWorker: (...[id, options]: Parameters<typeof real.startDesktopWorker>) =>
    id === 'run-program' ? new Worker(source, options) : real.startDesktopWorker(id, options) }
})
