import { publicResourcePoint, publicResourceReading, type PublicResourcePoint, type PublicResourceReading } from '@shared/resource-monitor-public';
import type { ResourceCapture } from '@shared/resource-monitor';
import { captureStretch } from './capture';
import { resourceHistory } from './history';
import { resourceSamplingSince, sampleOnDemand } from './resource-sampler';

/** The perf.* grant allows a short sample even with monitoring off. History reports when sampling started. */
async function currentReading(): Promise<PublicResourceReading> {
  return publicResourceReading(await sampleOnDemand());
}

const HISTORY_MAX_SPAN_MS = 24 * 60 * 60 * 1000;
export async function historyReading(since: number, until: number): Promise<{ points: PublicResourcePoint[]; count: number; note?: string }> {
  await sampleOnDemand();
  const from = Math.max(since, until - HISTORY_MAX_SPAN_MS);
  const { points, count } = resourceHistory.read(from, until);
  const first = points[0]?.timestamp ?? resourceSamplingSince() ?? until;
  // Nothing is recorded while the monitor is off: say from when there is, ❌ let a quiet stretch read as an idle app.
  const note = first > from + 60_000
    ? `Recorded only from ${new Date(first).toISOString()}: the resource monitor was not sampling before that (it samples while on in Settings → Resource monitor, and for a while after each perf.* reading).`
    : undefined;
  return { points: points.map(publicResourcePoint), count, ...(note ? { note } : {}) };
}

/** A trace of the main window: it needs no sampler, only the grant that let the reader ask. */
export function captureReading(seconds: number): Promise<ResourceCapture> {
  return captureStretch(seconds);
}

/** The three readings together, as a device's perf.* actions read them (main hands this to its device actions). */
export const resourceReadings = { snapshot: currentReading, history: historyReading, capture: captureReading };
