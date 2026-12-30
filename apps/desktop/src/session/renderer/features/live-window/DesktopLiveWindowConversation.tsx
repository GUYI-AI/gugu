import { useContext, useEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react';
import { observer } from 'mobx-react-lite';
import { SurfaceShownContext } from '@/lib/retainedSurface';
import { usePaneContext } from '../tabs/pane-context';
import { usePaneLayoutContext } from '../tabs/pane-layout-context';
import type { PaneLayoutStore } from '../tabs/pane-layout-store';
import type { SessionTabContext } from '../tabs/core/session-tab-context';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { sessionAgentBindings } from '../sessions/stores/session-agent-bindings';
import { isUnregistered } from '../sessions/stores/session-page-guards';
import { getSessionPageStore } from '../sessions/stores/session-selectors';
import { desktopLiveWindowTransport, desktopSourceTab } from './desktop-transport';
import { liveWindowConversationKey, useLiveWindowConversation } from './use-live-window-conversation';
import type { LiveWindowContext, LiveWindowKind } from './types';
import { agentBrowserState } from '../browser/agent-browser-state';
import { DesktopLiveWindow } from './DesktopLiveWindow';
import { bindDesktopLiveWindowActivity } from './desktop-context';
import { remoteHostsStore } from '../remote-hosts/remote-hosts-store';

export const DesktopLiveWindowConversation = observer(function DesktopLiveWindowConversation({ kind, children }: {
  kind: 'acp-chat' | 'session'; children: ReactNode;
}) {
  const { pane } = usePaneContext();
  const surface = useRef<HTMLDivElement>(null);
  const context = pane.ctx as SessionTabContext;
  const entries = [...pane.entries.values()].filter(entry => entry.kind === kind);
  return <div ref={surface} className="relative isolate h-full min-h-0" data-live-window-conversation>
    <div className="isolate h-full min-w-0">{children}</div>
    {entries.map(entry => <BoundWindow key={entry.tabId} chatTabId={entry.tabId}
      sessionId={(entry.state as { sessionId: string }).sessionId} projectId={context.projectId}
      shown={pane.resolvedTabs.some(tab => tab.tabId === entry.tabId && tab.isActive)} surface={surface} />)}
  </div>;
});

const BoundWindow = observer(function BoundWindow({ chatTabId, sessionId, projectId, shown, surface }: {
  chatTabId: string; sessionId: string; projectId: string; shown: boolean; surface: RefObject<HTMLDivElement | null>;
}) {
  const layout = usePaneLayoutContext();
  const pageShown = useContext(SurfaceShownContext);
  const machine = machineRegistry.machineOf(projectId);
  const agentId = sessionAgentBindings.bindingFor(sessionId)?.agentUserId ?? sessionId;
  // A session this page is still creating has no row on its host, which would refuse to read its live picture
  // ("Projection task has ended"). The page's state is observed: this draws again once the host has the row.
  const page = getSessionPageStore(projectId, sessionId);
  const context: LiveWindowContext = { conversationId: sessionId, deviceId: machine ?? 'local', sessionId, agentId,
    privateAgentChat: true, shown: shown && pageShown && !(page && isUnregistered(page)) };
  const transport = useMemo(() => desktopLiveWindowTransport(machine), [machine]);
  // The lifetime-bound host observer remains authoritative when another tab evicts this chat's React view.
  const connected = !machine || remoteHostsStore.connectionState(machine) === 'connected';
  const live = useLiveWindowConversation({ context, platform: 'desktop', connected, transport });
  useEffect(() => { bindDesktopLiveWindowActivity(live.conversation); }, [live.conversation]);
  const key = liveWindowConversationKey(context);
  // The small window steps aside while the source's own tab is on screen and comes back when that tab leaves.
  const tabOf = (kind: LiveWindowKind) => desktopSourceTab(machine, sessionId, kind, key);
  const openTab = () => { const kind = live.source?.kind; if (kind) showSourceTab(layout, chatTabId, kind, tabOf(kind)); };
  useEffect(() => {
    const root = surface.current;
    if (!root) return;
    const tool = (event: Event) => {
      if (!shown) return;
      const names = (event as CustomEvent<{ toolNames?: unknown }>).detail?.toolNames;
      if (!Array.isArray(names)) return;
      const kind = [...names].reverse().map(name => typeof name !== 'string' ? null
        : /(?:^|__)computer[-_]use__/.test(name) ? 'computer' as const
          : /(?:^|__)browser[-_]use__/.test(name) ? 'browser' as const
            // One tool for both: what it worked last.
            : /gugu__js$/.test(name) ? live.headerSource?.kind : null).find(Boolean);
      if (!kind) return;
      live.dispatch({ type: 'show-from-tool', kind });
      if (live.conversation.model.getSnapshot().source?.kind === kind) event.preventDefault();
    };
    root.addEventListener('session-tool-activation', tool);
    return () => root.removeEventListener('session-tool-activation', tool);
  }, [surface, shown, live.conversation]);
  // The page's own tab on screen already shows it: a small window over the chat would show the same page twice.
  const sourceTab = live.source ? tabOf(live.source.kind) : null;
  const tabShown = !!live.source && sourceTabs(layout, live.source.kind, tabOf(live.source.kind).kind).some(tab => tab.shown);
  // A page tab shows the page itself; the picture tab shows this same picture, so it keeps streaming there.
  const shownIn = !tabShown || !sourceTab ? null : sourceTab.kind === 'live-window' ? 'picture' : 'page';
  useEffect(() => { live.conversation.setSourceTab(shownIn); }, [live.conversation, shownIn]);
  // @@@one-switch - The view has one open/closed switch (the presentation mode); its tab only decides where it shows.
  // Closing it anywhere closes it everywhere: closing the last of its source tabs closes the view (the small window does
  // not take over), and closing the view (details card, header icon) closes its tabs. The Agent may hold several pages,
  // each in its own tab: closing one leaves the others. With the last tab of one kind gone while the other kind still has one,
  // only that kind steps out. A source tab that comes up opens the view, or brings its kind back.
  const tabs = (['browser', 'computer'] as const).flatMap(kind => sourceTabs(layout, kind, tabOf(kind).kind));
  const open = !!live.presentation && live.presentation.mode !== 'closed';
  const tabKey = tabs.map(tab => tab.tabId).join('\n');
  const seen = useRef({ tabs: new Map(tabs.map(tab => [tab.tabId, tab.source])), open });
  useEffect(() => {
    const before = seen.current, kinds = new Set(tabs.map(tab => tab.source));
    seen.current = { tabs: new Map(tabs.map(tab => [tab.tabId, tab.source])), open };
    // A source that ended closes the view by itself (model.ts); its tabs are then no longer the view's to close.
    if (before.open && !open) { if (live.headerSource) for (const tab of tabs) tab.pane.requestCloseTab(tab.tabId); return; }
    const added = tabs.find(tab => !before.tabs.has(tab.tabId) && (!open || !live.sources.some(source => source.kind === tab.source)));
    if (added) live.dispatch({ type: 'show-from-tool', kind: added.source });
    const gone = open ? [...new Set(before.tabs.values())].filter(kind => !kinds.has(kind)) : [];
    if (gone.length && !kinds.size) live.dispatch({ type: 'close' });
    else for (const kind of gone) live.dispatch({ type: 'close', kind });
  }, [tabKey, open]);
  return <div data-live-window-chat={chatTabId} className="contents">
    {live.visible && !tabShown && live.source && live.presentation && <DesktopLiveWindow
      source={live.sources.find(source => source.id === live.source?.id)!} sources={live.sources} state={live.presentation} connected={live.connected} dispatch={live.dispatch} openTab={openTab} />}
  </div>;
});

/** Bring the source's own tab forward; a Computer or remote page tab the person closed opens again beside the chat. */
function showSourceTab(layout: PaneLayoutStore, chatTabId: string, source: LiveWindowKind, tab: { kind: string; args: Record<string, unknown> }): void {
  const found = sourceTabs(layout, source, tab.kind)[0];
  if (found) {
    if (found.paneId) layout.setActiveGroup(found.paneId);
    found.pane.setActiveTab(found.tabId);
  } else if (tab.kind !== 'browser') layout.open(tab.kind, tab.args, { from: chatTabId, intent: 'beside', activate: true });
}

type SourceTabPane = { requestCloseTab(tabId: string): void; setActiveTab(tabId: string): void;
  resolvedTabs: readonly { tabId: string; kind: string; isActive: boolean; resource: unknown }[] };
/**
 * The tabs showing this conversation's source, anywhere in the layout (beside the chat, or in its own window). A browser
 * tab is the source's only while the Agent holds its page: the person's own browser tabs are not the Agent's page.
 */
function sourceTabs(layout: PaneLayoutStore, source: LiveWindowKind, kind: string) {
  const panes: { pane: SourceTabPane; paneId: string | null; shown: boolean }[] = [
    ...layout.groups.map(group => ({ pane: group.pane as SourceTabPane, paneId: group.paneId as string | null, shown: layout.isPaneShown(group.paneId) })),
    ...[...layout.windowPanes.values()].map(({ pane }) => ({ pane: pane as SourceTabPane, paneId: null, shown: true }))];
  return panes.flatMap(({ pane, paneId, shown }) => pane.resolvedTabs.filter(tab => tab.kind === kind && (kind !== 'browser'
    || agentBrowserState((tab.resource as { browserId?: string } | undefined)?.browserId ?? '') !== 'idle'))
    .map(tab => ({ pane, paneId, source, tabId: tab.tabId, shown: shown && tab.isActive })));
}
