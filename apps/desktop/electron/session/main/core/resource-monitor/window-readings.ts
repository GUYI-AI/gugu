/**
 * @@@window-readings — the sampler runs in the account's process, which has no window: what Gugu's own processes and
 * pages use is read by this computer's window when that process asks (window-capabilities.ts `resourceReadings`).
 */
import { app } from 'electron';
import type { RendererMetrics } from '@shared/renderer-metrics';
import type { ResourceContext } from '@shared/resource-monitor';
import { windowFacts } from './context';
import { readPageTotals, stopPageCounters, type PageTotals } from './page-metrics';
import { collectRendererMetrics } from './renderer-metrics';

/** `counters`: read the page's style and layout counters through its debugger; `stop`: monitoring ended, let go of it. */
export type WindowReadingsAsk = { counters: boolean } | { stop: true };

export type WindowReadings = {
  metrics: import('electron').ProcessMetric[];
  renderers: RendererMetrics[];
  totals: PageTotals;
  windows: ResourceContext['windows'];
};

let stops = 0;

/** Monitoring ended, or the process asking for it is gone. */
export function stopResourceReadings(): void {
  stops += 1;
  stopPageCounters();
}

export async function answerResourceReadings(ask: WindowReadingsAsk): Promise<WindowReadings | null> {
  if ('stop' in ask) {
    stopResourceReadings();
    return null;
  }
  const before = stops;
  const renderers = await collectRendererMetrics();
  // Checked after the await: a reading still on its way when monitoring stopped must not attach to the window again.
  const totals = await readPageTotals(renderers, ask.counters && stops === before);
  return { metrics: app.getAppMetrics(), renderers, totals, windows: windowFacts() };
}
