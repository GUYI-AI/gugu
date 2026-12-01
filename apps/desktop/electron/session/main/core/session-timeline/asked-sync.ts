import { hostAsks } from '../asks/host-asks';
import { entries, type TimelineEntry } from './timeline-entry-cache';

export function syncPending(entry: TimelineEntry): void {
  if (entry.disposed || entry.standIn) return;
  const asked = [...(hostAsks.get(entry.conversationId)?.values() ?? [])].map((ask) => ask.request);
  entry.timeline.syncPendingRequests([...entry.runtimeRequests, ...asked]);
}

/** Publish the already-owned host requests alongside the runtime queue. */
export function syncAsked(conversationId: string): void {
  const entry = entries.get(conversationId);
  if (entry) syncPending(entry);
}
