import { activityMs, groupDisplayName } from '@gugu/core/shared/ui/chatModels';
import { openInWindow } from '@renderer/app/screen-layout-actions';
import { observer } from 'mobx-react-lite';
import { displayStatusOf } from '@gugu/core/shared/ui/agentConversationStatusModels';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { readArchivedGroups, subscribeArchivedGroups } from '@/lib/archivedGroupsRead';
import { readIdentityDirectoryBridge } from '@/lib/identityDirectoryBridge';
import { isArchivedOwnedAgent, isOwnedAgent } from '@/lib/ownedAgentConversation';
import { useShellIdentity } from '@/lib/shellIdentity';
import { publishOneListHead, publishSidebarTasks, publishSidebarGroupAgents, useSidebarBirthGroup, type OneListHeadRow, type SidebarTask } from '@/lib/sidebarChatsBridge';
import { useChatSummaries } from '@/lib/chatSummariesBridge';
import { useSidebarPinnedAgents } from '@/lib/sidebarChatsBridge';
import { useSidebarFilters } from '@/lib/messages/useSidebarFilters';
import { matchesSidebarFilters, showsGroupAgents, withoutAgentDm } from '@/lib/sidebarOneList';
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
 * identity at all) is one more row of that list, placed by time among the conversations. That place is inside the chat
 * list — the shell's — so these are handed over (publishSidebarTasks) and the list draws and walks them as its own.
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
  const { filters } = useSidebarFilters();
  const pins = useSidebarPinnedAgents();
  const birthGroup = useSidebarBirthGroup();
  // Scope the creation-group picker and identity requests too. Unread and mentions belong to the eventual DM or task.
  const membership = filters.filter(filter => typeof filter !== 'string');
  const grouped = showsGroupAgents(filters) ? groupAgentSessions(sidebarFamilies.get(), chats, archived)
    .filter(({ agentUserId }) => matchesSidebarFilters(membership, 'agent', false, false, agentUserId)) : [];
  const groupedIds = new Set(grouped.map(({ agentUserId }) => agentUserId));
  // An archived or removed agent of mine leaves at once, as its conversation does: its session is archived by the computer
  // that holds it, which may be off.
  const gone = (id: string | null) => !!id && isArchivedOwnedAgent(identities?.[id], profiles?.[id], owner);
  const visible = ({ agentUserId: id }: { agentUserId: string | null }) =>
    !gone(id) && !(id && groupedIds.has(id)) && matchesSidebarFilters(filters, 'agent', false, false, id);
  const pinned = birthGroup ? [] : withoutAgentDm(pins, chats.values()).filter(visible);
  const pinnedIds = new Set(pinned.map((pin) => pin.sessionId));
  const standalone = birthGroup ? [] : withoutAgentDm(sidebarStore.standaloneSessions(displaced), chats.values()).filter(visible);
  const withoutChat = standalone.filter((session) => !pinnedIds.has(session.sessionId));
  // After a reload nothing may have read these agents yet (their conversations are hidden). Each is asked for once; one that
  // cannot be read keeps its row.
  const asked = useRef(new Set<string>());
  const unread = identities
    ? [...pinned, ...standalone, ...grouped].flatMap(({ agentUserId }) => agentUserId && !profiles?.[agentUserId] && !asked.current.has(agentUserId) ? [agentUserId] : [])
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
  // The rows above the chat list's, for the one order ⌘↑/⌘↓ walk (the chat list walks; sidebarChatsBridge).
  const head: OneListHeadRow[] = pinned.map((pin) => ({ id: `task:${pin.sessionId}`, lit: () => oneListSessionLit(pin.sessionId), open: () => openSidebarSession(pin.projectId, pin.sessionId) }));
  const tasks: SidebarTask[] = withoutChat.map((session) => ({
    sessionId: session.sessionId,
    agentUserId: session.agentUserId,
    title: session.title,
    time: session.time,
    status: session.presentation ? displayStatusOf(session.presentation.tone) : undefined,
    lit: oneListSessionLit(session.sessionId),
    open: (beside) => openSidebarSession(session.projectId, session.sessionId, beside),
    menu: (at, onClose) => <OneListSessionMenu projectId={session.projectId} sessionId={session.sessionId} at={at} onClose={onClose} />,
    draw: session.agentUserId ? undefined : () => <OneListSessionRow projectId={session.projectId} sessionId={session.sessionId} />,
  }));
  const taskKey = tasks.map((task) => `${task.sessionId}:${task.agentUserId ?? ''}:${task.status ?? ''}:${task.time}:${task.lit}:${task.title}`).join(',');
  useEffect(() => {
    publishSidebarTasks(tasks);
    return () => publishSidebarTasks([]);
    // Everything that decides a row is in its key; `open` reads the stores when it runs.
  }, [taskKey]);
  const headOrder = head.map((row) => row.id).join(',');
  useEffect(() => {
    publishOneListHead(head);
    return () => publishOneListHead(null);
    // The rows' ids say all: lit and open read the stores when walked.
  }, [headOrder]);
  return (
    <>
      {pinned.length ? (
        <div className="mb-[6px] flex flex-col" data-sidebar-one-list-pinned="">
          {pinned.map((pin) => <OneListSessionRow key={pin.sessionId} projectId={pin.projectId} sessionId={pin.sessionId} agentId={pin.agentUserId} />)}
        </div>
      ) : null}
      {/* A task without a conversation is drawn inside the chat list, by it (`tasks` above). */}
      <SidebarChatsSection />
    </>
  );
});
