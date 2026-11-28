import { myAgentsInChat, type ChatAgentEntry, type ChatAgentScope } from './chat-agents';
import { activityMs, compareByRecentActivity } from '@gugu/core/shared/ui/chatModels';

// #2548 固定到左侧栏 (Pin to sidebar). 置顶 only orders a session first within the list it is in; 固定到左侧栏 puts any
// agent of mine at the top of the desktop left list: one that lives in a group or under a parent session gets its own row
// there; a standalone one moves its own row up.

export type SidebarPinMenuAction = 'pin' | 'unpin';

/**
 * Which 固定到左侧栏 item the session menu offers, next to 置顶: every session, a child too (pinned, it gets a row of its
 * own besides standing under its parent). Desktop only by construction: the session menu lives in the task renderer,
 * which never runs in the phone shell (ui-visual-spec §2, lint-enforced).
 */
export function sidebarPinMenuAction(isPinnedToSidebar: boolean | undefined): SidebarPinMenuAction {
  return isPinnedToSidebar === true ? 'unpin' : 'pin';
}

/** Where an agent lives; the pinned row names it. Callers may carry more (an id to open it). */
export type SidebarAgentHome = { name: string };

/** A group my agents can live in, with whom it counts as its agents (the inner sidebar's scope). */
export type SidebarHomeCandidate = SidebarAgentHome & { scope: ChatAgentScope };

/**
 * Where a session's agent lives: the first group whose inner-sidebar column lists it (myAgentsInChat, the same reading as
 * 智能体), so the pinned row names the column the agent stays in. null = it lives in none (a standalone agent).
 */
export function sidebarAgentHome<H extends SidebarHomeCandidate>(entry: ChatAgentEntry, homes: readonly H[]): H | null {
  return homes.find((home) => myAgentsInChat([entry], home.scope).length > 0) ?? null;
}

/** The facts of a session this needs; both a mounted session's data and a listed directory row map onto it. */
export type SidebarPinCandidate = {
  sessionId: string;
  isPinnedToSidebar?: boolean;
  archivedAt?: string | null;
  lastInteractedAt?: string | null;
  createdAt?: string | null;
};

export type PinnedSidebarAgent<T extends SidebarPinCandidate, H extends SidebarAgentHome> = { session: T; home: H | null };

/**
 * The agents pinned to the top of the left list, in display order (newest interaction first, like the Pinned section).
 * A session counts when it is pinned to the sidebar and not archived, wherever its agent lives and whether or not it has
 * a parent session (`homeOf` returns the group; null = none). The same session listed twice (overlapping snapshots) counts once,
 * the later listing winning.
 */
export function pinnedSidebarAgents<T extends SidebarPinCandidate, H extends SidebarAgentHome>(
  sessions: readonly T[],
  homeOf: (session: T) => H | null
): PinnedSidebarAgent<T, H>[] {
  const latest = new Map<string, T>();
  for (const session of sessions) latest.set(session.sessionId, session);
  const pinned: PinnedSidebarAgent<T, H>[] = [];
  for (const session of latest.values()) {
    if (session.isPinnedToSidebar !== true || session.archivedAt) continue;
    pinned.push({ session, home: homeOf(session) });
  }
  // 智能体的那一种次序(compareByRecentActivity),同侧栏「我的智能体」。
  const stamp = ({ session }: PinnedSidebarAgent<T, H>) => ({ id: session.sessionId, activityMs: activityMs(session.lastInteractedAt, session.createdAt) });
  return pinned.sort((a, b) => compareByRecentActivity(stamp(a), stamp(b)));
}
