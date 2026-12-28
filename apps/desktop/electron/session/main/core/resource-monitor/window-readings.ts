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

export async function answerResourceReadings(ask: WindowReadingsAsk): Promise<WindowReadings | null> {
  if ('stop' in ask) {
    stopPageCounters();
    return null;
  }
  const renderers = await collectRendererMetrics();
  return { metrics: app.getAppMetrics(), renderers, totals: await readPageTotals(renderers, ask.counters), windows: windowFacts() };
}
