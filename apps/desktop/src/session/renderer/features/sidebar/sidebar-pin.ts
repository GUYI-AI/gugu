import { myAgentsInChat, type ChatAgentEntry, type ChatAgentScope } from './chat-agents';
import { activityMs, compareByRecentActivity } from '@gugu/core/shared/ui/chatModels';

// #2548 固定到左侧栏 (Pin to sidebar). 置顶 only orders a session first within the list it is in; 固定到左侧栏 gives
// an agent that lives in a group or a project its own row at the top of the desktop left list, saying where it lives.

export type SidebarPinMenuAction = 'pin' | 'unpin';

/**
 * Which 固定到左侧栏 item to offer for a session, including a child. The menu lives in the desktop task renderer,
 * which never runs in the phone shell (ui-visual-spec §2, lint-enforced).
 */
export function sidebarPinMenuAction(input: {
  isPinnedToSidebar: boolean | undefined;
}): SidebarPinMenuAction {
  return input.isPinnedToSidebar === true ? 'unpin' : 'pin';
}

/** Where an agent lives; the pinned row names it. Callers may carry more (an id to open it). */
export type SidebarAgentHome = { kind: 'group' | 'project'; name: string };

/** A group or project my agents can live in, with whom it counts as its agents (the inner sidebar's scope). */
export type SidebarHomeCandidate = SidebarAgentHome & { scope: ChatAgentScope };

/**
 * Where a session's agent lives: the first group or project whose inner-sidebar column lists it (myAgentsInChat, the
 * same reading as 我的智能体 / 智能体), so the pinned row names the column the agent stays in. A project comes before a
 * group: the session's work is in its project. null = it lives in neither (a standalone agent).
 */
export function sidebarAgentHome<H extends SidebarHomeCandidate>(entry: ChatAgentEntry, homes: readonly H[]): H | null {
  const ordered = [...homes.filter((home) => home.kind === 'project'), ...homes.filter((home) => home.kind === 'group')];
  return ordered.find((home) => myAgentsInChat([entry], home.scope).length > 0) ?? null;
}

/** The facts of a session this needs; both a mounted session's data and a listed directory row map onto it. */
export type SidebarPinCandidate = {
  sessionId: string;
  parentSessionId?: string | null;
  isPinnedToSidebar?: boolean;
  archivedAt?: string | null;
  lastInteractedAt?: string | null;
  createdAt?: string | null;
};

export type PinnedSidebarAgent<T extends SidebarPinCandidate, H extends SidebarAgentHome> = { session: T; home: H | null };

/**
 * The agents pinned to the top of the left list, in display order (newest interaction first, like the Pinned section).
 * A pinned, unarchived session counts wherever it lives. The same session listed twice counts once.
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
