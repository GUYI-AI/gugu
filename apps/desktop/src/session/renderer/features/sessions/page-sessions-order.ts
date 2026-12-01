import { activityMs, compareByRecentActivity } from '@gugu/core/shared/ui/chatModels';
import type { SessionStore } from './page-sessions-store';
import { lookupPageSessions } from './stores/page-sessions-lookup';
import type { SessionPageStore } from './stores/session-store';

// A module of its own so the sidebar store reads this without importing session-selectors (that import closed the
// cycle app-state -> sidebar-store -> session-selectors -> project-selectors -> app-state).

// @@@sessionpage otty-state — the session's conversation rows (the session itself), in the agent order
// (compareByRecentActivity); this is the enumeration the sidebar buckets from.
export function pageSessions(store: SessionPageStore): SessionStore[] {
  const mgr = lookupPageSessions(store.data.id);
  if (!mgr) return [];
  const stamp = (session: SessionStore) => ({ id: session.data.id, activityMs: activityMs(session.data.lastInteractedAt, session.data.createdAt) });
  return Array.from(mgr.sessions.values()).sort((a, b) => compareByRecentActivity(stamp(a), stamp(b)));
}
