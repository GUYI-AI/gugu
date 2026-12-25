import { takeWorkspaceWatches } from './files/file-system/workspace-watches';
import { takeTimelineSubscriptions } from './session-timeline/controller';

/** Detach the entire sender before releasing anything, including on reentrant disconnects. */
export function releaseSubscriptionsOf(sender: number): void {
  const stops = [...takeWorkspaceWatches(sender), ...takeTimelineSubscriptions(sender)];
  const failures: unknown[] = [];
  for (const stop of stops) {
    try { stop(); } catch (error) { failures.push(error); }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, 'Failed to release sender subscriptions');
}
