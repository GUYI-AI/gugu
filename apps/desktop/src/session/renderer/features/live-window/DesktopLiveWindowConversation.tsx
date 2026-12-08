import { useContext, useEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react';
import { observer } from 'mobx-react-lite';
import { SurfaceShownContext } from '@/lib/retainedSurface';
import { usePaneContext } from '../tabs/pane-context';
import { usePaneLayoutContext } from '../tabs/pane-layout-context';
import type { PaneLayoutStore } from '../tabs/pane-layout-store';
import type { SessionTabContext } from '../tabs/core/session-tab-context';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { sessionAgentBindings } from '../sessions/stores/session-agent-bindings';
import { desktopLiveWindowTransport, desktopSourceTab } from './desktop-transport';
import { liveWindowConversationKey, useLiveWindowConversation } from './use-live-window-conversation';
import type { LiveWindowAction, LiveWindowContext } from './types';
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
  const context: LiveWindowContext = { conversationId: sessionId, deviceId: machine ?? 'local', sessionId, agentId,
    privateAgentChat: true, shown: shown && pageShown };
  const transport = useMemo(() => desktopLiveWindowTransport(machine), [machine]);
  // The lifetime-bound host observer remains authoritative when another tab evicts this chat's React view.
  const connected = !machine || remoteHostsStore.connectionState(machine) === 'connected';
  const live = useLiveWindowConversation({ context, platform: 'desktop', connected, transport });
  useEffect(() => { bindDesktopLiveWindowActivity(live.conversation); }, [live.conversation]);
  const key = liveWindowConversationKey(context);
  const dispatch = (action: LiveWindowAction) => {
    const kind = live.source?.kind;
    live.dispatch(action);
    if ((action.type === 'show-tab' || action.type === 'close-small') && kind) showSourceTab(layout, chatTabId, desktopSourceTab(machine, sessionId, kind, key));
  };
  useEffect(() => {
    const root = surface.current;
    if (!root) return;
    const focus = (event: FocusEvent) => {
      const target = event.target as HTMLElement;
      if (!shown || target.closest('[data-live-window-picture]')) return;
      if (target.matches('textarea,[contenteditable="true"],input') && target.closest('[data-session-chat-surface],[data-region="composer"],.xterm')) live.dispatch({ type: 'composer-focus' });
    };
    const tool = (event: Event) => {
      if (!shown) return;
      const names = (event as CustomEvent<{ toolNames?: unknown }>).detail?.toolNames;
      if (!Array.isArray(names)) return;
      const kind = [...names].reverse().map(name => typeof name !== 'string' ? null
        : /(?:^|__)computer[-_]use__/.test(name) ? 'computer' as const
          : /(?:^|__)browser[-_]use__/.test(name) ? 'browser' as const : null).find(Boolean);
      if (!kind) return;
      live.dispatch({ type: 'show-from-tool', kind });
      if (live.conversation.model.getSnapshot().source?.kind === kind) event.preventDefault();
    };
    root.addEventListener('focusin', focus); root.addEventListener('session-tool-activation', tool);
    return () => { root.removeEventListener('focusin', focus); root.removeEventListener('session-tool-activation', tool); };
  }, [surface, shown, live.conversation]);
  // The page's own tab on screen already shows it: a small window over the chat would show the same page twice.
  const sourceTab = live.source ? desktopSourceTab(machine, sessionId, live.source.kind, key) : null;
  const tabShown = !!sourceTab && sourceTabShown(layout, sourceTab.kind);
  // A page tab shows the page itself; the picture tab shows this same picture, so it keeps streaming there.
  const shownIn = !tabShown ? null : sourceTab.kind === 'live-window' ? 'picture' : 'page';
  useEffect(() => { live.conversation.setSourceTab(shownIn); }, [live.conversation, shownIn]);
  return <div data-live-window-chat={chatTabId} className="contents">
    {live.visible && !tabShown && live.source && live.presentation && <DesktopLiveWindow
      source={live.sources.find(source => source.id === live.source?.id)!} sources={live.sources} state={live.presentation} connected={live.connected} dispatch={dispatch} />}
  </div>;
});

/** Bring the source's own tab forward; a Computer or remote page tab the person closed opens again beside the chat. */
function showSourceTab(layout: PaneLayoutStore, chatTabId: string, tab: { kind: string; args: Record<string, unknown> }): void {
  const found = [...layout.groups.map(group => ({ ...group, paneId: group.paneId as string | null })),
    ...[...layout.windowPanes.values()].map(({ pane }) => ({ pane, paneId: null }))]
    .flatMap(({ pane, paneId }) => pane.resolvedTabs.filter(candidate => candidate.kind === tab.kind).map(candidate => ({ pane, paneId, candidate })))[0];
  if (found) {
    if (found.paneId) layout.setActiveGroup(found.paneId);
    found.pane.setActiveTab(found.candidate.tabId);
  } else if (tab.kind !== 'browser') layout.open(tab.kind, tab.args, { from: chatTabId, intent: 'beside', activate: true });
}

/** A tab of this kind is the active tab of a pane on screen (beside the chat, or in its own window). */
function sourceTabShown(layout: PaneLayoutStore, kind: string): boolean {
  const active = (pane: { resolvedTabs: readonly { kind: string; isActive: boolean }[] }) =>
    pane.resolvedTabs.some(tab => tab.kind === kind && tab.isActive);
  return layout.groups.some(group => layout.isPaneShown(group.paneId) && active(group.pane))
    || [...layout.windowPanes.values()].some(({ pane }) => active(pane));
}
