import { observer } from 'mobx-react-lite';
import { useEffect } from 'react';
import { useChatSummaries, type ChatSummary } from '@/lib/chatSummariesBridge';
import { publishSidebarPinnedAgents, type SidebarPinnedAgent } from '@/lib/sidebarChatsBridge';
import { chatScope, mySidebarAgents } from './inner-sidebar-scope';
import { sidebarSessionFacts } from './sidebar-pin-actions';
import { pinnedSidebarAgents, sidebarAgentHome, type SidebarHomeCandidate } from './sidebar-pin';

export type PinnedSidebarRow = SidebarPinnedAgent & { projectId: string };

/**
 * #2548 固定到左侧栏: my pinned agents, in display order (read inside an observer). Where each lives = the group whose
 * inner column lists it (chatScope, the column's own reading), named as the list names that chat; one in no group has
 * none. A session with no 咕咕 identity yet is not here: it already has its own row (oneListTail).
 */
export function pinnedSidebarRows(summaries: ReadonlyMap<string, ChatSummary>): PinnedSidebarRow[] {
  const homes: (SidebarHomeCandidate & { chatId: string })[] = [];
  for (const [chatId, summary] of summaries) {
    if (summary.kind !== 'group' || !summary.name) continue;
    homes.push({ name: summary.name, chatId, scope: chatScope({ kind: 'group', chatId }, summaries) });
  }
  const sessions = mySidebarAgents().map((entry) => ({ ...entry, sessionId: entry.id, ...sidebarSessionFacts(entry.projectId, entry.id) }));
  return pinnedSidebarAgents(sessions, (session) => sidebarAgentHome(session, homes)).flatMap(({ session, home }) =>
    session.agentUserId
      ? [{ agentUserId: session.agentUserId, sessionId: session.id, projectId: session.projectId, home: home && { name: home.name, chatId: home.chatId } }]
      : []
  );
}

/**
 * Hands the pinned agents to the shell, which draws the DM row of each that has one at the top of the chat list
 * (sidebarChatsBridge); the one list draws the others itself (SidebarOneList). Draws nothing.
 */
export const PinnedSidebarAgentsPublisher = observer(function PinnedSidebarAgentsPublisher() {
  const rows: SidebarPinnedAgent[] = pinnedSidebarRows(useChatSummaries()).map(({ agentUserId, sessionId, home }) => ({ agentUserId, sessionId, home }));
  // 依赖是序列化后的那一份:每次渲染新建的数组不算变化(publish 自己也只在变了时才通知)。
  const key = JSON.stringify(rows);
  useEffect(() => publishSidebarPinnedAgents(rows), [key]);
  return null;
});
