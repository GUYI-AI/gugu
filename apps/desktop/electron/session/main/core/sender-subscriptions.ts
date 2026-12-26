import { takeWorkspaceWatches, watchingSenders } from './files/file-system/workspace-watches';
import { takeTimelineSubscriptions } from './session-timeline/controller';
import { releaseEach } from './release-each';

/** Detach the entire sender before releasing anything, including on reentrant disconnects. */
export function releaseSubscriptionsOf(sender: number): void {
  releaseEach([...takeWorkspaceWatches(sender), ...takeTimelineSubscriptions(sender)], stop => stop(), 'Failed to release sender subscriptions');
}

/** Every sender that watches files or Git: each watch holds the local runtime, which closes once none does. */
export function releaseWatchingSenders(): void {
  releaseEach(watchingSenders(), releaseSubscriptionsOf, 'Failed to release what the windows watch');
}
