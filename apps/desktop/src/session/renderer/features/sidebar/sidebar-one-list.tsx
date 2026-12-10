import { observer } from 'mobx-react-lite';
import { useEffect } from 'react';
import { publishOneListEnds, publishSidebarFreshAgents, useSidebarFilters, type OneListEndRow, type SidebarFreshAgent } from '@/lib/sidebarChatsBridge';
import { useChatSummaries } from '@/lib/chatSummariesBridge';
import { useSidebarPinnedAgents } from '@/lib/sidebarChatsBridge';
import { freshBeforeChatList, matchesSidebarFilters, oneListTail, withoutAgentDm } from '@/lib/sidebarOneList';
import { useSampleProject } from '@renderer/features/sample-project/use-sample-project';
import { sidebarStore } from '@renderer/lib/stores/app-state';
import { OneListSessionRow, oneListSessionLit } from './one-list-session-row';
import { openSidebarSession } from './sidebar-session-item';
import { openSampleProject, SampleProjectSidebar } from './sample-project-row';
import { sampleProjectInView } from '@renderer/features/sample-project/sample-project-view';
import { SidebarChatsSection } from './sidebar-chats-section';

/**
 * GUYI-AI/gugu#2548 the left sidebar as one list: the chat list drawn into its slot holds my standalone agents, groups
 * and people (lib/sidebarOneList). A standalone task whose agent has no conversation in the chat list (none yet, or no
 * identity at all), and the sample project, come after every conversation row (oneListTail), so none of them goes
 * missing. The conversation rows are walked by the chat list itself (⌘↑/⌘↓).
 *
 * #2304 except a task just created: its row belongs among the conversations, where its agent's conversation will land
 * in a moment, and that place is inside the chat list — the shell's. So it is handed over (publishSidebarFreshAgents)
 * and the list draws and walks it as one of its own; ❌ drawn here, above the list, where a pinned conversation would
 * sit above it and the row would move once its conversation arrived.
 */

export const SidebarOneList = observer(function SidebarOneList() {
  const sample = useSampleProject();
  const chats = useChatSummaries();
  const filters = useSidebarFilters();
  const pins = useSidebarPinnedAgents();
  const showAgents = matchesSidebarFilters(filters, 'agent', false, false);
  const pinned = showAgents ? withoutAgentDm(pins, chats.values()) : [];
  const pinnedIds = new Set(pinned.map((pin) => pin.sessionId));
  const withoutChat = showAgents
    ? withoutAgentDm(sidebarStore.standaloneSessions, chats.values()).filter((session) => !pinnedIds.has(session.sessionId))
    : [];
  const { fresh, rest } = freshBeforeChatList(withoutChat, chats.values());
  const tail = oneListTail(rest, sample.shown && sample.owner !== null && matchesSidebarFilters(filters, 'group', false, false));
  // The rows above and after the chat list's, for the one order ⌘↑/⌘↓ walk (the chat list walks; sidebarChatsBridge).
  const sessionRow = (projectId: string, sessionId: string): OneListEndRow =>
    ({ id: `task:${sessionId}`, lit: () => oneListSessionLit(sessionId), open: () => openSidebarSession(projectId, sessionId) });
  const head = pinned.map((pin) => sessionRow(pin.projectId, pin.sessionId));
  // #2304 a task just created, handed to the chat list to draw among its own rows, where its agent's conversation will
  // land (sidebarFreshLines) — so the row stays put when that conversation takes its place. Its walk is the list's too.
  const freshAgents: SidebarFreshAgent[] = fresh.map((session) => ({
    sessionId: session.sessionId,
    agentUserId: session.agentUserId,
    time: session.time,
    lit: oneListSessionLit(session.sessionId),
    open: (beside) => openSidebarSession(session.projectId, session.sessionId, beside),
  }));
  const freshOrder = freshAgents.map((agent) => `${agent.sessionId}:${agent.agentUserId ?? ''}:${agent.time}:${agent.lit}`).join(',');
  useEffect(() => {
    publishSidebarFreshAgents(freshAgents);
    return () => publishSidebarFreshAgents([]);
    // Everything that decides a row is in its key; `open` reads the stores when it runs.
  }, [freshOrder]);
  const end = tail.map((row) => row.kind === 'sample' ? { id: 'sample', lit: sampleProjectInView, open: openSampleProject } : sessionRow(row.projectId, row.sessionId));
  const order = `${head.map((row) => row.id).join(',')}|${end.map((row) => row.id).join(',')}`;
  useEffect(() => {
    publishOneListEnds({ head, tail: end });
    return () => publishOneListEnds(null);
    // The rows' ids say all: lit and open read the stores when walked.
  }, [order]);
  return (
    <>
      {pinned.length ? (
        <div className="-mb-2 pt-2" data-sidebar-one-list-pinned="">
          {pinned.map((pin) => <OneListSessionRow key={pin.sessionId} projectId={pin.projectId} sessionId={pin.sessionId} agentId={pin.agentUserId} />)}
        </div>
      ) : null}
      {/* A just-created agent's row is drawn inside the chat list, by it (freshAgents above). */}
      <SidebarChatsSection />
      {tail.length > 0 ? (
        // The chat list ends in its 8px bottom padding; these rows continue it (-mt-2), then end the same way, in the
        // chat list's gutter (the scroll box's).
        <div className="-mt-2 pb-2" data-sidebar-one-list-tail="">
          {tail.map((row) =>
            row.kind === 'sample' ? (
              <SampleProjectSidebar key="sample" />
            ) : (
              <OneListSessionRow key={`task:${row.sessionId}`} projectId={row.projectId} sessionId={row.sessionId} />
            )
          )}
        </div>
      ) : null}
    </>
  );
});
