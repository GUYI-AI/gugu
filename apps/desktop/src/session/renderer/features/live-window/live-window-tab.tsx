import { Monitor } from '@/lib/icons';
import type { TabProvider, TabResource } from '../tabs/core/tab-provider';
import { createTabProvider } from '../tabs/core/tab-provider-registry';
import { registeredTabView } from '../tabs/core/tab-views';
import { GenericTabItem, GenericTabDragPreview } from '../tabs/tab-bar/generic-tab-item';
import { findLiveWindowConversation } from './use-live-window-conversation';
import type { LiveWindowConversation } from '@gugu/core/shared/chat-list/conversation';
import { useLiveWindowLabels } from './desktop-labels';

/**
 * A computer on another machine, in a tab: the conversation's own picture, the one its small window draws. This computer
 * has no tab of that machine's screen (its Computer Use tab shows this computer), so the picture itself is the tab.
 */
type LiveWindowTabState = { conversationKey: string };
export class LiveWindowTabResource implements TabResource {
  constructor(readonly conversation: LiveWindowConversation) {}
  dispose() {}
}
export const liveWindowTabProvider: TabProvider<'live-window', LiveWindowTabState, LiveWindowTabResource, LiveWindowTabState> = createTabProvider({
  kind: 'live-window', resourceKey: state => state.conversationKey, placementKey: () => 'browser',
  // It lives as long as the conversation's picture: nothing to bring back after a restart.
  isPersistent: () => false, reopenable: false,
  onBeforeOpen: state => findLiveWindowConversation(state.conversationKey) ? { conversationKey: state.conversationKey } : null,
  initialize: entry => {
    const conversation = findLiveWindowConversation(entry.state.conversationKey);
    if (!conversation) throw new Error('The live conversation has ended');
    return new LiveWindowTabResource(conversation);
  },
  dispose: (_entry, resource) => resource.dispose(),
  TabBarItem: function LiveWindowTabItem({ tab, host, ctx }) {
    return <GenericTabItem tab={tab} host={host} ctx={ctx} label={useLiveWindowLabels()('computer')} preSlot={<Monitor className="size-3" />} />;
  },
  TabBarItemDragPreview: function LiveWindowTabDragPreview() { return <GenericTabDragPreview label={useLiveWindowLabels()('computer')} />; },
  TabContent: registeredTabView('live-window'),
});
