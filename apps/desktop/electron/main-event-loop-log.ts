import { monitorEventLoopDelay } from 'node:perf_hooks';

/** Event-loop delay is observable after a stall; it does not identify its CPU work or exclude device sleep. */
export function logMainEventLoopStalls(info: (detail: { durationMs: number }, message: string) => void): () => void {
  const delay = monitorEventLoopDelay({ resolution: 100 });
  delay.enable();
  const timer = setInterval(() => {
    const durationMs = delay.max / 1e6 - 100; // Extra delay beyond the normal sampling interval.
    if (durationMs > 2000) info({ durationMs: Math.round(durationMs) }, 'Main event loop delayed over 2 seconds');
    delay.reset();
  }, 1000);
  timer.unref();
  return () => { clearInterval(timer); delay.disable(); };
}
