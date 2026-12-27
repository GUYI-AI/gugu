import { returnToScreen, showRecordedPlace } from '@renderer/app/screen-layout-actions';
import { screenLayout } from '@renderer/app/screen-layout';
import { isScreenView } from '@renderer/app/screen-views';
import { getSessionView } from '@renderer/features/sessions/stores/session-selectors';
import { appState } from '@renderer/lib/stores/app-state';
import type { HistoryEntry } from '@renderer/lib/stores/navigation-history-store';

export function applyHistoryEntry(entry: HistoryEntry): void {
  if (entry.kind === 'view') {
    const chatId = entry.viewId === 'chat' ? (entry.params as { chatId?: string }).chatId : undefined;
    if (chatId) showRecordedPlace({ kind: 'chat', chatId });
    appState.navigation._applyNavigation(entry.viewId, entry.params);
  } else {
    showRecordedPlace({ kind: 'session', projectId: entry.projectId, sessionId: entry.sessionId });
    appState.navigation._applyNavigation('session', {
      projectId: entry.projectId,
      sessionId: entry.sessionId,
    });
    if (entry.tabId) getSessionView(entry.projectId, entry.sessionId)?.activePane.setActiveTab(entry.tabId);
  }
}

export function navigateBack(canGoBack: boolean): void {
  if (!canGoBack) return;
  appState.history.back(applyHistoryEntry);
}

/** @@@toggle-page — a toggle page's button: opens the page, and pressed while it shows returns to the page before it. */
export function togglePage(viewId: 'automations' | 'session-history'): void {
  const { navigation, history } = appState;
  if (navigation.pageViewId !== viewId) return navigation.navigate(viewId);
  const page = navigation.returnViewId;
  history.leave(
    (entry) => entry.kind === 'view' && navigation.isOverPage(entry.viewId),
    () => {
      if (page && !isScreenView(page)) navigation.navigate(page);
      // The screen may have changed under the page: return to what it shows now, empty if its only session was archived.
      else if (screenLayout.layout) returnToScreen();
      else navigation.navigate(page ? 'screen' : 'home');
    }
  );
  // What shows there may not be what that step recorded: the step follows.
  history.follow();
}

export function navigateForward(canGoForward: boolean): void {
  if (!canGoForward) return;
  appState.history.forward(applyHistoryEntry);
}
