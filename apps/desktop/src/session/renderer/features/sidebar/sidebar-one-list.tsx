import { observer } from 'mobx-react-lite';
import { useEffect, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { readShellSlots } from '@/lib/shellSlots';
import { ONE_LIST_PROJECT_SLOT_PREFIX, publishOneListEnds, type OneListEndRow } from '@/lib/sidebarChatsBridge';
import { useChatSummaries } from '@/lib/chatSummariesBridge';
import { useSidebarPinnedAgents } from '@/lib/sidebarChatsBridge';
import { oneListTail, withoutAgentDm } from '@/lib/sidebarOneList';
import { AccountProjectsError } from '@renderer/features/projects/components/account-projects-error';
import { accountProjectsStore } from '@renderer/features/projects/stores/account-projects-store';
import { useSampleProject } from '@renderer/features/sample-project/use-sample-project';
import { useWorkspaceLayoutContext } from '@renderer/lib/layout/layout-provider';
import { sidebarStore } from '@renderer/lib/stores/app-state';
import { OneListSessionRow, oneListSessionLit } from './one-list-session-row';
import { openSidebarSession } from './sidebar-session-item';
import { SidebarProjectItem } from './project-item';
import { openSampleProject, SampleProjectSidebar } from './sample-project-row';
import { sampleProjectInView } from '@renderer/features/sample-project/sample-project-view';
import { SidebarChatsSection } from './sidebar-chats-section';

/**
 * GUYI-AI/gugu#2548 the left sidebar as one list: the chat list drawn into its slot holds my standalone agents, groups,
 * project groups and people (lib/sidebarOneList). An account project whose project group is not in the chat list yet has
 * no conversation: it stands among the conversation rows at the time its group's row will have, in an element the chat
 * list leaves there (a shell slot, ONE_LIST_PROJECT_SLOT_PREFIX), and is drawn into it as the conversation row it stands for. A standalone
 * task whose agent has no conversation in the chat list (none yet, or no identity at all), and the sample project, come after every conversation row (oneListTail), so
 * none of them goes missing: a new agent's task keeps its row there until its conversation reaches the chat list. The conversation rows are walked by the chat list itself (⌘↑/⌘↓). When the account project
 * list cannot be read, the list ends with that line and its retry (the projects it still shows are the last ones read);
 * collapsed, the rail has no room for it.
 */
const NO_SLOTS: ReadonlyMap<string, HTMLElement> = new Map();

export const SidebarOneList = observer(function SidebarOneList() {
  const sample = useSampleProject();
  const { isLeftOpen } = useWorkspaceLayoutContext();
  const slots = readShellSlots();
  const shellSlots = useSyncExternalStore(
    (listener) => slots?.subscribeSlots(listener) ?? (() => {}),
    () => slots?.getSlots() ?? NO_SLOTS
  );
  const chats = useChatSummaries();
  const pinned = withoutAgentDm(useSidebarPinnedAgents(), chats.values());
  const pinnedIds = new Set(pinned.map((pin) => pin.sessionId));
  const tail = oneListTail(withoutAgentDm(sidebarStore.standaloneSessions, chats.values()).filter((session) => !pinnedIds.has(session.sessionId)), sample.shown && sample.owner !== null);
  const readError = isLeftOpen && accountProjectsStore.status === 'error';
  // The rows above and after the chat list's, for the one order ⌘↑/⌘↓ walk (the chat list walks; sidebarChatsBridge).
  const sessionRow = (projectId: string, sessionId: string): OneListEndRow =>
    ({ id: `task:${sessionId}`, lit: () => oneListSessionLit(sessionId), open: () => openSidebarSession(projectId, sessionId) });
  const head = pinned.map((pin) => sessionRow(pin.projectId, pin.sessionId));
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
      <SidebarChatsSection />
      {[...shellSlots].map(([key, element]) => {
        if (!key.startsWith(ONE_LIST_PROJECT_SLOT_PREFIX)) return null;
        const chatId = key.slice(ONE_LIST_PROJECT_SLOT_PREFIX.length);
        // The chat list placed it from the same account project list; a project that has just left that list leaves its
        // place on the chat list's next render.
        const project = sidebarStore.sidebarProjects.find((ref) => ref.chatId === chatId);
        return project ? createPortal(<SidebarProjectItem projectId={project.id} />, element, key) : null;
      })}
      {tail.length > 0 || readError ? (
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
          {readError ? <AccountProjectsError className="px-2 py-2 text-xs" /> : null}
        </div>
      ) : null}
    </>
  );
});
