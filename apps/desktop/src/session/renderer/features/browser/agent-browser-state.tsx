import { observable, runInAction } from 'mobx';
import { useEffect } from 'react';
import { events, rpc } from '@renderer/lib/ipc';
import { log } from '@renderer/utils/logger';
import { browserAgentStateChannel, type BrowserAgentState } from '@shared/events/browserEvents';

/**
 * Main reports whether an Agent holds each page and is operating it (core/browser/agent-browser-state.ts); the page's
 * tab draws the Agent bar from it. Run control belongs to the Agent conversation, not the browser.
 */
const states = observable.map<string, BrowserAgentState>();
/** Events seen per page: when a query (syncAgentBrowserState) answers after an event arrived, the event wins. */
const eventCount = new Map<string, number>();
const queryCount = new Map<string, number>();

function record(browserId: string, state: BrowserAgentState): void {
  if (state === 'idle') states.delete(browserId);
  else states.set(browserId, state);
}

events.on(browserAgentStateChannel, ({ browserId, state }) => {
  eventCount.set(browserId, (eventCount.get(browserId) ?? 0) + 1);
  runInAction(() => record(browserId, state));
});

/** Query current activity on mount/visibility/focus; events alone can be missed. */
export async function syncAgentBrowserState(browserId: string): Promise<void> {
  const before = eventCount.get(browserId) ?? 0;
  const query = (queryCount.get(browserId) ?? 0) + 1;
  queryCount.set(browserId, query);
  try {
    const { state } = await rpc.browser.agentState(browserId);
    if (queryCount.get(browserId) !== query || (eventCount.get(browserId) ?? 0) !== before) return;
    runInAction(() => record(browserId, state));
  } catch (error) {
    log.warn('[agent-browser-state] could not read the agent state', { browserId, error });
  }
}

/** Ask while the tab is on screen, and again when its window regains focus (the person came back from another app). */
export function useAgentBrowserStateSync(browserId: string, active: boolean, hostWindow: Window): void {
  useEffect(() => {
    if (!active) return;
    void syncAgentBrowserState(browserId);
    const onFocus = () => void syncAgentBrowserState(browserId);
    hostWindow.addEventListener('focus', onFocus);
    return () => hostWindow.removeEventListener('focus', onFocus);
  }, [active, browserId, hostWindow]);
}

export function agentBrowserState(browserId: string): BrowserAgentState {
  return states.get(browserId) ?? 'idle';
}
