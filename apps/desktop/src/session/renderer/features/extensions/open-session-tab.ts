import { when } from 'mobx';
import type { TabOpenIntent } from '@shared/view-state';
import { asProvisioned, getSessionPageStore } from '@renderer/features/sessions/stores/session-selectors';
import { sessionConversationTabId } from '../sessions/view/session-pane-policy';
import { sessionPaneReady } from '../sessions/session-pane-ready';
import { rendererLogger } from '../../../../lib/log';

const sessionLog = rendererLogger('gugu-session');

/** Opens a host-validated HTTP(S) URL in the owning task without changing routes. */
export function openHostRequestedExtensionInSessionWhenReady({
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
  const reportError = (error: unknown) => onResult({
    success: false,
    error: error instanceof Error ? error.message : String(error),
  });
  const open = async () => {
    const session = asProvisioned(getSessionPageStore(projectId, sessionId));
    try {
      if (!session?.viewModel) throw new Error('target session pane is unavailable');
      if (ifAbsent && tabKind === 'computer-use.preview') {
        const { revealLiveWindow } = await import('../live-window/reveal-live-window');
        await revealLiveWindow(projectId, sessionId, 'computer');
        onResult({ success: true });
        return;
      }
      if (!session.viewModel.activePane.registry.has(tabKind)) {
        // A host installation may not be registered in this window yet. Load the extension UI only on that path.
        const { registerInstalledExtensionTabs } = await import('./register-extension-tabs');
        await registerInstalledExtensionTabs();
      }
      // paneLayout.open only warns on an unknown kind. Tell the host when it could not open anything.
      if (!session.viewModel.activePane.registry.has(tabKind)) {
        throw new Error(`"${tabKind}" is not a tab kind this window knows about`);
      }
      const layout = session.viewModel.paneLayout;
      if (ifAbsent && layout.groups.some(group => [...group.pane.entries.values()].some(entry => entry.kind === tabKind))) {
        onResult({ success: true });
        return;
      }
      if (reveal) {
        // Prefer the named existing tab, then the first of this kind.
        const candidates = layout.groups.flatMap(group => [...group.pane.entries.values()]
          .filter(entry => entry.kind === tabKind).map(entry => ({ group, entry })));
        const found = candidates.find(({ entry }) => entry.tabId === tabId) ?? candidates.at(0);
        if (found) {
          layout.setActiveGroup(found.group.paneId);
          found.group.pane.setActiveTab(found.entry.tabId);
          onResult({ success: true });
          return;
        }
      }
      // Pane layout supports extension kinds. Host requests open beside the conversation without stealing focus.
      layout.open(tabKind, {}, {
        from: sessionConversationTabId(layout, sessionId), intent: reveal ? intent : 'beside', activate: reveal,
      });
      onResult({ success: true });
    } catch (error) {
      reportError(error);
    }
  };
  return when(sessionPaneReady(projectId, sessionId), () => { void open(); }, {
    timeout,
    onError: (error: unknown) => {
      sessionLog.error({ projectId, sessionId, tabKind, error }, 'Timed out opening a host-validated extension tab');
      reportError(error);
    },
  });
}
