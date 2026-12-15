import { releaseWorkspaceWatches } from './files/file-system/workspace-watches';
import { releaseSubscriptionsOf as releaseTimelineSubscriptions } from './session-timeline/controller';

/** A renderer document and a network connection each own the subscriptions made by their sender. */
export function releaseSubscriptionsOf(sender: number): void {
  releaseWorkspaceWatches(sender);
  releaseTimelineSubscriptions(sender);
}
