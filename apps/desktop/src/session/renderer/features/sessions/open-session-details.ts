import { openSessionInSessionWhenReady } from './open-session-in-session';
import { getSessionView } from './stores/session-selectors';

/**
 * Opens a session's 详情 tab beside its conversation, in the session page it is shown in.
 */
export function openSessionDetails(page: { projectId: string; sessionId: string }, sessionId: string): void {
  const view = getSessionView(page.projectId, page.sessionId);
  if (!view) throw new Error('The session page is not open');
  view.paneLayout.openBeside('session-details', { sessionId });
}

/** The same for a session just navigated to: once its page and conversation are up. */
export function openSessionDetailsWhenReady(target: { projectId: string; sessionId: string }): void {
  openSessionInSessionWhenReady({
    ...target,
    // A page that could not be shown (its machine away and nothing of it here) says so itself; there is no tab to add.
    onReady: () => { if (getSessionView(target.projectId, target.sessionId)) openSessionDetails(target, target.sessionId); },
  });
}
