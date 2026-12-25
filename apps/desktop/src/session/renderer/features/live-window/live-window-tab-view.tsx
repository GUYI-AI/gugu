import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { observer } from 'mobx-react-lite';
import { SurfaceShownContext } from '@/lib/retainedSurface';
import type { TabContentProps } from '../tabs/core/tab-provider';
import type { LiveWindowTabResource } from './live-window-tab';
import { LiveWindowPicture } from './use-live-window-conversation';
import { LiveWindowDisconnected } from './LiveWindowHeaderIcon';
import { fitLiveWindow } from './geometry';

export const TabContent = observer(function LiveWindowTabContent({ host }: TabContentProps) {
  const tab = host.resolvedTabs.find(tab => tab.kind === 'live-window' && tab.isActive);
  return tab ? <Screen key={tab.tabId} resource={tab.resource as LiveWindowTabResource} /> : null;
});
/** The small window's picture, fitted to the tab. It is mounted only while on screen: then the small window steps aside. */
function Screen({ resource }: { resource: LiveWindowTabResource }) {
  const { conversation } = resource, holder = useId(), shown = useContext(SurfaceShownContext);
  const snapshot = useSyncExternalStore(conversation.model.subscribe, conversation.model.getSnapshot, conversation.model.getSnapshot);
  const root = useRef<HTMLDivElement>(null), [bounds, setBounds] = useState({ width: 0, height: 0 });
  useEffect(() => { conversation.setVisible(holder, shown); return () => conversation.setVisible(holder, false); }, [conversation, holder, shown]);
  useLayoutEffect(() => {
    const element = root.current; if (!element) return;
    const measure = () => setBounds({ width: element.clientWidth, height: element.clientHeight });
    measure(); const observer = new ResizeObserver(measure); observer.observe(element); return () => observer.disconnect();
  }, []);
  const source = snapshot.sources.find(source => source.kind === 'computer'), fit = fitLiveWindow(source?.size ?? null, bounds);
  return <div ref={root} className="relative h-full min-h-0 bg-background-1" data-live-window="tab">
    {shown && source && fit && <div data-live-window-picture data-live-window-stale={!snapshot.connected || undefined} className="absolute" style={{ left: fit.left, top: fit.top, width: fit.width, height: fit.height }}>
      <LiveWindowPicture conversation={conversation} sourceId={source.id} /><LiveWindowDisconnected connected={snapshot.connected} />
    </div>}
  </div>;
}
