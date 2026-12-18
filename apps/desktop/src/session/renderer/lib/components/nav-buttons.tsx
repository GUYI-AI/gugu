import { getSessionView } from '@renderer/features/sessions/stores/session-selectors';
import { appState } from '@renderer/lib/stores/app-state';
import type { HistoryEntry } from '@renderer/lib/stores/navigation-history-store';

export function applyHistoryEntry(entry: HistoryEntry): void {
  if (entry.kind === 'view') {
    appState.navigation._applyNavigation(entry.viewId, entry.params);
  } else {
    appState.navigation._applyNavigation('session', {
      projectId: entry.projectId,
      sessionId: entry.sessionId,
    });
    getSessionView(entry.projectId, entry.sessionId)?.activePane.setActiveTab(entry.tabId);
  }
}

export function navigateBack(canGoBack: boolean): void {
  if (!canGoBack) return;
  appState.history.back(applyHistoryEntry);
}

export function navigateForward(canGoForward: boolean): void {
  if (!canGoForward) return;
  appState.history.forward(applyHistoryEntry);
}
