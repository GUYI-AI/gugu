import { liveWindowSourcesChanged } from '../app-pages/live-window-source-changes';

let sequence = 0;
const sessions = new Map<string, Map<string, number>>();

/** Only an admitted Agent call, of an App or of `js` on a page, advances this order. Watching never calls this. */
export function recordLiveWindowActivity(sessionId: string, appId: string): void {
  if (appId !== 'browser-use' && appId !== 'computer-use') return;
  const activity = sessions.get(sessionId) ?? new Map<string, number>();
  activity.set(appId, ++sequence);
  sessions.set(sessionId, activity);
  liveWindowSourcesChanged(sessionId);
}

export function liveWindowActivity(sessionId: string, appId: string): number | undefined {
  return sessions.get(sessionId)?.get(appId);
}
