import { events } from '@main/lib/events';
import { browserAgentStateChannel, type BrowserAgentState } from '@shared/events/browserEvents';

/**
 * Which browser pages an Agent holds through a task-page lease, and whether one of its commands is running on the page
 * right now. The lease (apps/session-app-page-host.ts) reports; the page's tab draws the bar at the bottom of the page.
 * The event fires on change only; a tab that comes on screen asks for the current state.
 */
const states = new Map<string, BrowserAgentState>();

export function setAgentBrowserState(browserId: string, state: BrowserAgentState): void {
  if ((states.get(browserId) ?? 'idle') === state) return;
  if (state === 'idle') states.delete(browserId);
  else states.set(browserId, state);
  events.emit(browserAgentStateChannel, { browserId, state });
}

export function agentBrowserStateOf(browserId: string): BrowserAgentState {
  return states.get(browserId) ?? 'idle';
}
