import { activityMs, groupDisplayName } from '@gugu/core/shared/ui/chatModels';
import { openInWindow } from '@renderer/app/screen-layout-actions';
import { useRestoredAgents } from '@/lib/messages/restoredAgents';
import { observer } from 'mobx-react-lite';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { readArchivedGroups, subscribeArchivedGroups } from '@/lib/archivedGroupsRead';
import { readIdentityDirectoryBridge } from '@/lib/identityDirectoryBridge';
import { isArchivedOwnedAgent, isOwnedAgent } from '@/lib/ownedAgentConversation';
import { useShellIdentity } from '@/lib/shellIdentity';
import { publishOneListEnds, publishSidebarFreshAgents, publishSidebarGroupAgents, useSidebarFilters, useSidebarBirthGroup, type OneListEndRow, type SidebarFreshAgent } from '@/lib/sidebarChatsBridge';
import { useChatSummaries } from '@/lib/chatSummariesBridge';
import { useSidebarPinnedAgents } from '@/lib/sidebarChatsBridge';
import { freshBeforeChatList, matchesSidebarFilters, oneListTail, withoutAgentDm } from '@/lib/sidebarOneList';
import { groupAgentSessions } from './group-agent-rows';
import { sidebarFamilies } from './inner-sidebar-scope';
import { screenLayout } from '@renderer/app/screen-layout';
import { appState, sidebarStore } from '@renderer/lib/stores/app-state';
import { OneListSessionMenu, OneListSessionRow, oneListSessionLit } from './one-list-session-row';
import { openSidebarSession } from './sidebar-session-item';
import { SidebarChatsSection } from './sidebar-chats-section';

/**
 * GUYI-AI/gugu#2548 the left sidebar as one list: the chat list drawn into its slot holds my standalone agents, groups
 * and people (lib/sidebarOneList). A standalone task whose agent has no conversation in the chat list (none yet, or no
 * identity at all) comes after every conversation row (oneListTail), so none of them goes
 * missing. The conversation rows are walked by the chat list itself (⌘↑/⌘↓).
 *
 * #2304 except a task just created: its row belongs among the conversations, where its agent's conversation will land
 * in a moment, and that place is inside the chat list — the shell's. So it is handed over (publishSidebarFreshAgents)
 * and the list draws and walks it as one of its own; ❌ drawn here, above the list, where a pinned conversation would
 * sit above it and the row would move once its conversation arrived.
 */

export const SidebarOneList = observer(function SidebarOneList() {
  const chats = useChatSummaries();
  const archived = useSyncExternalStore(subscribeArchivedGroups, readArchivedGroups);
  const owner = useShellIdentity()?.ownerId;
  const directory = readIdentityDirectoryBridge();
  const identities = useSyncExternalStore(listener => directory?.subscribe(listener) ?? (() => {}), () => directory?.getSnapshot());
  const profiles = useSyncExternalStore(listener => directory?.subscribe(listener) ?? (() => {}), () => directory?.getProfiles());
  const displaced = (chatId: string, id: string | null) => {
    const agent = id ? identities?.[id] : undefined;
    return archived.has(chatId) && isOwnedAgent(agent, owner) && !isArchivedOwnedAgent(agent, id ? profiles?.[id] : undefined, owner);
  };
  const filters = useSidebarFilters();
  const pins = useSidebarPinnedAgents();
  const birthGroup = useSidebarBirthGroup();
  const grouped = filters.includes('agent') ? groupAgentSessions(sidebarFamilies.get(), chats, archived) : [];
  const groupedIds = new Set(grouped.map(({ agentUserId }) => agentUserId));
  const showAgents = !birthGroup && matchesSidebarFilters(filters, 'agent', false, false);
  // An archived or removed agent of mine leaves at once, as its conversation does: its session is archived by the computer
  // that holds it, which may be off.
  const gone = (id: string | null) => !!id && isArchivedOwnedAgent(identities?.[id], profiles?.[id], owner);
  const pinned = showAgents ? withoutAgentDm(pins, chats.values()).filter((pin) => !gone(pin.agentUserId) && !groupedIds.has(pin.agentUserId)) : [];
  const pinnedIds = new Set(pinned.map((pin) => pin.sessionId));
  const standalone = showAgents ? withoutAgentDm(sidebarStore.standaloneSessions(displaced), chats.values()) : [];
  const withoutChat = standalone.filter((session) => !pinnedIds.has(session.sessionId) && !gone(session.agentUserId) && !(session.agentUserId && groupedIds.has(session.agentUserId)));
  // After a reload nothing may have read these agents yet (their conversations are hidden). Each is asked for once; one that
  // cannot be read keeps its row.
  const asked = useRef(new Set<string>());
  const unread = identities
    ? [...(showAgents ? pins : []), ...standalone, ...grouped].flatMap(({ agentUserId }) => agentUserId && !profiles?.[agentUserId] && !asked.current.has(agentUserId) ? [agentUserId] : [])
    : [];
  const unreadKey = [...new Set(unread)].join(',');
  useEffect(() => {
    if (!unreadKey) return;
    const ids = unreadKey.split(',');
    ids.forEach((id) => asked.current.add(id));
    directory?.ensure(ids);
  }, [unreadKey]);
  const view = grouped.length ? appState.navigation.currentViewId : undefined;
  const focused = view === 'session' ? (appState.navigation.viewParamsStore.session as { sessionId?: string } | undefined)?.sessionId
    : view === 'screen' ? screenLayout.recentSession?.sessionId : undefined;
  const groupRows = grouped.flatMap(({ entry, agentUserId, home }) => {
    const identity = identities?.[agentUserId];
    if (!identity || !isOwnedAgent(identity, owner) || gone(agentUserId) || !profiles?.[agentUserId]) return [];
    return [{
      agentId: agentUserId, projectId: entry.projectId, home: { ...home, name: groupDisplayName(home) },
      title: identity.display_name, sessionId: entry.id, time: entry.time || activityMs(null, entry.createdAt),
      lit: focused === entry.id, unread: !!entry.unseen,
      open: (beside?: boolean) => openSidebarSession(entry.projectId, entry.id, beside),
      openWindow: () => openInWindow({ kind: 'session', projectId: entry.projectId, sessionId: entry.id }),
    }];
  });
  const groupOrder = JSON.stringify(groupRows);
  useEffect(() => {
    publishSidebarGroupAgents(groupRows);
  }, [groupOrder]);
  useEffect(() => () => publishSidebarGroupAgents([]), []);
  const { bySession } = useRestoredAgents();
  const { fresh, rest } = freshBeforeChatList(withoutChat, chats.values());
  const tail = oneListTail(rest.filter(row => !bySession.has(row.sessionId)));
  for (const row of rest) if (bySession.has(row.sessionId)) fresh.push(row);
  // The rows above and after the chat list's, for the one order ⌘↑/⌘↓ walk (the chat list walks; sidebarChatsBridge).
  const sessionRow = (projectId: string, sessionId: string): OneListEndRow =>
    ({ id: `task:${sessionId}`, lit: () => oneListSessionLit(sessionId), open: () => openSidebarSession(projectId, sessionId) });
  const head = pinned.map((pin) => sessionRow(pin.projectId, pin.sessionId));
  // #2304 a task just created, handed to the chat list to draw among its own rows, where its agent's conversation will
  // land (sidebarFreshLines) — so the row stays put when that conversation takes its place. Its walk is the list's too.
  const freshAgents: SidebarFreshAgent[] = fresh.map((session) => ({
    sessionId: session.sessionId,
    agentUserId: session.agentUserId,
    title: session.title,
    time: Math.max(session.time, bySession.get(session.sessionId)?.time ?? 0),
    lit: oneListSessionLit(session.sessionId),
    open: (beside) => openSidebarSession(session.projectId, session.sessionId, beside),
    menu: (at, onClose) => <OneListSessionMenu projectId={session.projectId} sessionId={session.sessionId} at={at} onClose={onClose} />,
  }));
  const freshOrder = freshAgents.map((agent) => `${agent.sessionId}:${agent.agentUserId ?? ''}:${agent.time}:${agent.lit}:${agent.title}`).join(',');
  useEffect(() => {
    publishSidebarFreshAgents(freshAgents);
    return () => publishSidebarFreshAgents([]);
    // Everything that decides a row is in its key; `open` reads the stores when it runs.
  }, [freshOrder]);
  const end = tail.map((row) => sessionRow(row.projectId, row.sessionId));
  const order = `${head.map((row) => row.id).join(',')}|${end.map((row) => row.id).join(',')}`;
  useEffect(() => {
    publishOneListEnds({ head, tail: end });
    return () => publishOneListEnds(null);
    // The rows' ids say all: lit and open read the stores when walked.
  }, [order]);
  return (
    <>
      {pinned.length ? (
        <div className="mb-[6px] flex flex-col" data-sidebar-one-list-pinned="">
          {pinned.map((pin) => <OneListSessionRow key={pin.sessionId} projectId={pin.projectId} sessionId={pin.sessionId} agentId={pin.agentUserId} />)}
        </div>
      ) : null}
      {/* A just-created agent's row is drawn inside the chat list, by it (freshAgents above). */}
      <SidebarChatsSection />
      {tail.length > 0 ? (
        // The chat list ends in its 8px bottom padding; these rows continue it (-mt-2), then end the same way, in the
        // chat list's gutter (the scroll box's).
        <div className="-mt-2 pb-2" data-sidebar-one-list-tail="">
          {tail.map((row) => <OneListSessionRow key={`task:${row.sessionId}`} projectId={row.projectId} sessionId={row.sessionId} />)}
        </div>
      ) : null}
    </>
  );
});
