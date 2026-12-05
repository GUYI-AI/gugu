import { observer } from 'mobx-react-lite';
import { useEffect } from 'react';
import { publishOneListEnds, type OneListEndRow } from '@/lib/sidebarChatsBridge';
import { useChatSummaries } from '@/lib/chatSummariesBridge';
import { useSidebarPinnedAgents } from '@/lib/sidebarChatsBridge';
import { freshBeforeChatList, oneListTail, withoutAgentDm } from '@/lib/sidebarOneList';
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
 * missing: a new agent's task keeps its row there until its conversation reaches the chat list. The conversation rows
 * are walked by the chat list itself (⌘↑/⌘↓).
 */

export const SidebarOneList = observer(function SidebarOneList() {
  const sample = useSampleProject();
  const chats = useChatSummaries();
  const pinned = withoutAgentDm(useSidebarPinnedAgents(), chats.values());
  const pinnedIds = new Set(pinned.map((pin) => pin.sessionId));
  const withoutChat = withoutAgentDm(sidebarStore.standaloneSessions, chats.values()).filter((session) => !pinnedIds.has(session.sessionId));
  const { fresh, rest } = freshBeforeChatList(withoutChat, chats.values());
  const tail = oneListTail(rest, sample.shown && sample.owner !== null);
  // The rows above and after the chat list's, for the one order ⌘↑/⌘↓ walk (the chat list walks; sidebarChatsBridge).
  const sessionRow = (projectId: string, sessionId: string): OneListEndRow =>
    ({ id: `task:${sessionId}`, lit: () => oneListSessionLit(sessionId), open: () => openSidebarSession(projectId, sessionId) });
  const head = [...pinned.map((pin) => sessionRow(pin.projectId, pin.sessionId)), ...fresh.map((session) => sessionRow(session.projectId, session.sessionId))];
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
      {fresh.length ? (
        // A just-created agent, until its conversation reaches the chat list (freshBeforeChatList).
        <div className="-mb-2 pt-2" data-sidebar-one-list-fresh="">
          {fresh.map((session) => <OneListSessionRow key={`task:${session.sessionId}`} projectId={session.projectId} sessionId={session.sessionId} />)}
        </div>
      ) : null}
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
