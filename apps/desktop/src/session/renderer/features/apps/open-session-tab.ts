import { when } from 'mobx';
import type { TabOpenIntent } from '@shared/view-state';
import { asProvisioned, getSessionPageStore } from '@renderer/features/sessions/stores/session-selectors';
import { sessionConversationTabId } from '../sessions/view/session-pane-policy';
import { sessionPaneReady } from '../sessions/session-pane-ready';
import { rendererLogger } from '../../../../lib/log';

const sessionLog = rendererLogger('gugu-session');

/** Opens a host-validated HTTP(S) URL in the owning task without changing routes. */
export function openHostRequestedAppInSessionWhenReady({
  projectId,
  sessionId,
  tabKind,
  intent,
  reveal = false,
  tabId,
  ifAbsent = false,
  onResult,
  timeout = 10_000,
}: {
  projectId: string;
  sessionId: string;
  tabKind: string;
  intent: TabOpenIntent;
  reveal?: boolean;
  tabId?: string;
  ifAbsent?: boolean;
  onResult: (result: { success: boolean; error?: string }) => void;
  timeout?: number;
}): () => void {
  return when(
    sessionPaneReady(projectId, sessionId),
    () => {
      void (async () => {
        const session = asProvisioned(getSessionPageStore(projectId, sessionId));
        try {
          if (!session?.viewModel) throw new Error('target session pane is unavailable');
          if (ifAbsent && tabKind === 'computer-use.preview') {
            const { revealLiveWindow } = await import('../live-window/reveal-live-window');
            await revealLiveWindow(projectId, sessionId, 'computer');
            onResult({ success: true }); return;
          }
          // Settings registers its own installs. An install in main may reach this window first, so register again if needed.
          // Import the tab UI only here: its telemetry side effects otherwise fail store tests.
          if (!session.viewModel.activePane.registry.has(tabKind)) {
            const { registerInstalledAppTabs } = await import('./register-app-tabs');
            await registerInstalledAppTabs();
          }
          // ❌ Report failure here: paneLayout.open only warns on an unknown kind, so success would leave the host with no visible tab.
          if (!session.viewModel.activePane.registry.has(tabKind)) {
            throw new Error(`"${tabKind}" is not a tab kind this window knows about`);
          }
          const { paneLayout: layout } = session.viewModel;
          // #7317: Computer Use keeps the session’s existing tab in place on first use.
          if (ifAbsent && layout.groups.some(group => [...group.pane.entries.values()].some(entry => entry.kind === tabKind))) {
            onResult({ success: true });
            return;
          }
          if (reveal) {
            // #6387: Repeated clicks on a link or banner reveal the named tab, then the first matching tab; ❌ duplicate tabs.
            const candidates = layout.groups.flatMap(group => [...group.pane.entries.values()]
              .filter(entry => entry.kind === tabKind).map(entry => ({ group, entry })));
            const found = candidates.find(({ entry }) => entry.tabId === tabId) ?? candidates[0];
            if (found) {
              layout.setActiveGroup(found.group.paneId);
              found.group.pane.setActiveTab(found.entry.tabId);
              onResult({ success: true });
              return;
            }
          }
          // paneLayout accepts runtime App kinds; activePane accepts built-ins. Apps open beside the conversation, and host requests leave focus alone.
          layout.open(tabKind, {}, {
            from: sessionConversationTabId(layout, sessionId), intent: reveal ? intent : 'beside', activate: reveal,
          });
          onResult({ success: true });
        } catch (error) {
          onResult({
            success: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      })();
    },
    {
      timeout,
      onError: (error: unknown) => {
        sessionLog.error({
          projectId,
          sessionId,
          tabKind,
          error,
        }, 'Timed out opening a host-validated extension tab');
        onResult({
          success: false,
          error: error instanceof Error ? error.message : String(error),
        });
      },
    },
  );
}
