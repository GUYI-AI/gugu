import { observer } from 'mobx-react-lite';
import { useChatSummaries } from '@/lib/chatSummariesBridge';
import { oneListTail, pinsWithoutChat } from '@/lib/sidebarOneList';
import { useSampleProject } from '@renderer/features/sample-project/use-sample-project';
import { sidebarStore } from '@renderer/lib/stores/app-state';
import { OneListTaskRow } from './one-list-task-row';
import { SampleProjectSidebar } from './sample-project-row';
import { SidebarChatsSection } from './sidebar-chats-section';
import { pinnedSidebarRows } from './sidebar-pinned-agents';

/**
 * GUYI-AI/gugu#2548 the left sidebar as one list: the chat list drawn into its slot holds my standalone agents, groups
 * and people (lib/sidebarOneList). A pinned agent with no DM in that list stands above it as its pinned session's row
 * (pinsWithoutChat). A standalone task whose session has no 咕咕 identity, and the sample project, come after every
 * conversation row (oneListTail), so none of them goes missing. The conversation rows are walked by the chat
 * list itself (⌘↑/⌘↓).
 */
export const SidebarOneList = observer(function SidebarOneList() {
  const sample = useSampleProject();
  const summaries = useChatSummaries();
  const pinned = pinsWithoutChat(pinnedSidebarRows(summaries), summaries.values());
  const tail = oneListTail(sidebarStore.tasksWithoutAgent, sample.shown && sample.owner !== null);
  return (
    <>
      {pinned.length > 0 ? (
        // Above the chat list, which starts with its 8px top padding: these rows start the same way and run into it.
        <div className="-mb-2 pt-2" data-sidebar-one-list-pinned="">
          {pinned.map((pin) => <OneListTaskRow key={`pin:${pin.sessionId}`} projectId={pin.projectId} sessionId={pin.sessionId} agentId={pin.agentUserId} />)}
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
              <OneListTaskRow key={`task:${row.sessionId}`} projectId={row.projectId} sessionId={row.sessionId} />
            )
          )}
        </div>
      ) : null}
    </>
  );
});
