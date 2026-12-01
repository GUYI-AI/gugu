import '@/i18n/registerAssistantCatalog';
import '../assistant/assistant-today.css';
import { useCallback, useEffect, useSyncExternalStore, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { PanelToggleIcon } from '@/components/PanelToggleIcon';
import { readShellSlots } from '@/lib/shellSlots';
import { appConversationSlotKey, readAppConversationSurfaceBridge } from '@/lib/appConversationSurfaceBridge';
import { AssistantChatTop } from '@renderer/features/assistant/assistant-chat-top';
import { rpc } from '@renderer/lib/ipc';
import { log } from '@renderer/utils/logger';
import { CONVERSATION_SURFACE_PANEL_INSET } from '@shared/extensions/unread-binding';
import { setAppConversationPanelCollapsed, useAppConversationPanelCollapsed } from './app-conversation-panel';
import { AppPagePlace } from './app-page-place';

/** The App's main page has this tab id here, as on its page of its own (`AppMainPanel`). */
const DOCK = 'dock';
/**
 * The corner the collapse control sits in, over the App's page: the very box `panel.inset` tells the App, so what it is told
 * is what is covered at every width. The control is centred in its height and 16px in from the right, as on the built-in
 * panel's top row. Above the page (a resident page is drawn in the root layer), clicks outside the control reach the page.
 */
const CORNER: CSSProperties = {
  position: 'absolute', top: 0, right: 0, width: CONVERSATION_SURFACE_PANEL_INSET.right, height: CONVERSATION_SURFACE_PANEL_INSET.top,
  display: 'flex', alignItems: 'center', justifyContent: 'flex-start', zIndex: 'var(--z-pane-resident-chrome)', pointerEvents: 'none',
};

function report(extensionId: string, tabKind: string, shown: { chatId: string; collapsed: boolean } | null): void {
  void rpc.extensions.reportConversationSurface({ extensionId, tabKind, tabId: DOCK, shown }).then((result) => {
    if (!result.success) log.warn('App conversation surface report refused:', result.error);
  }, (error: unknown) => log.warn('App conversation surface report failed:', error));
}

/**
 * #1925 An App's main page that declares `contributes.conversationSurface`: the frame of the built-in assistant page
 * (assistant-view.tsx) — the conversation its binding is bound to as the main column, the page as the collapsible panel on
 * its right, half each. The conversation is the shell's native one, drawn into the column's slot
 * (AppConversationSurfaceHost); only while the shell says it may be drawn (account, installed App, grant, membership) is
 * there a frame at all — otherwise the page opens alone, exactly as an App's page does.
 *
 * Kept from the built-in frame: search and「展开面板」in the column's top row, 「收起面板」over the top-right corner of the
 * panel as on the built-in's top row, the panel's state remembered on this computer. The App's page fills the panel, so a
 * page drawing its own top row (name, tabs) lines up with the built-in's; `panel.inset` tells it which corner to keep clear.
 */
export function AppConversationFrame({ extensionId, tabKind }: {
  extensionId: string;
  tabKind: string;
}) {
  const { t } = useTranslation('assistant');
  const bridge = readAppConversationSurfaceBridge();
  const chatId = useSyncExternalStore(
    (listener) => bridge?.subscribe(listener) ?? (() => undefined),
    () => bridge?.getSnapshot()[extensionId] ?? null,
  );
  const collapsed = useAppConversationPanelCollapsed(extensionId);
  // What main tells the App's pages (`gugu.bindings.onSurface`): drawn beside this conversation, the panel as it is; or not.
  useEffect(() => report(extensionId, tabKind, chatId ? { chatId, collapsed } : null), [extensionId, tabKind, chatId, collapsed]);
  useEffect(() => () => report(extensionId, tabKind, null), [extensionId, tabKind]);
  const column = useCallback(
    (element: HTMLDivElement | null) => readShellSlots()?.setSlot(appConversationSlotKey(extensionId), element),
    [extensionId],
  );

  if (!chatId) return <AppPagePlace tabKind={tabKind} />;
  const setCollapsed = (next: boolean) => setAppConversationPanelCollapsed(extensionId, next);
  return (
    <div className="ta-app" data-panel={collapsed ? 'closed' : 'open'} data-testid="app-conversation-surface">
      <div className="ta-chat-col" data-testid="app-conversation-column">
        <AssistantChatTop testIdPrefix="app-conversation" identity={null} chatId={chatId} onSettings={null} panelOpen={!collapsed} onExpand={() => setCollapsed(false)} />
        <div ref={column} className="ta-chat" data-app-conversation-slot={extensionId} />
      </div>
      {collapsed ? null : (
        <section className="ta-panel" data-testid="app-conversation-panel">
          <AppPagePlace tabKind={tabKind} />
          <div style={CORNER} data-testid="app-conversation-panel-corner">
            <button type="button" className="ta-circle ta-panel-collapse" style={{ pointerEvents: 'auto' }} aria-label={t('panel.collapse')} title={t('panel.collapse')} onClick={() => setCollapsed(true)} data-testid="app-conversation-panel-collapse">
              <PanelToggleIcon side="right" open />
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
