import { observer } from 'mobx-react-lite';
import { useEffect } from 'react';
import { useChatSummaries } from '@/lib/chatSummariesBridge';
import { publishSidebarPinnedAgents, publishSidebarRoomAgentActivity, type SidebarPinnedAgent } from '@/lib/sidebarChatsBridge';
import { myAgentsInChat } from './chat-agents';
import { chatScope, mySidebarAgents } from './inner-sidebar';
import type { InnerSidebarRoomAnchor } from './inner-sidebar-anchor';
import { sidebarSessionFacts } from './sidebar-pin-actions';
import { pinnedSidebarAgents, sidebarAgentHome, type SidebarHomeCandidate } from './sidebar-pin';

/**
 * #2548 固定到左侧栏: my pinned agents that live in a group, for the top of the one list (the shell draws their DM rows,
 * sidebarChatsBridge). Where each lives = the group whose inner column lists it (chatScope, the column's own reading),
 * named as the list names that chat. Also publish the newest turn of the same group’s agents for row ordering. Draws nothing.
 */
export const PinnedSidebarAgentsPublisher = observer(function PinnedSidebarAgentsPublisher() {
  const summaries = useChatSummaries();
  const homes: (SidebarHomeCandidate & { chatId: string })[] = [];
  for (const [chatId, summary] of summaries) {
    if (summary.kind !== 'group' || !summary.name) continue;
    const anchor: InnerSidebarRoomAnchor = { kind: 'group', chatId };
    homes.push({ kind: anchor.kind, name: summary.name, chatId, scope: chatScope(anchor, summaries) });
  }
  const entries = mySidebarAgents();
  const activity: Record<string, number> = {};
  for (const home of homes) {
    const last = Math.max(0, ...myAgentsInChat(entries, home.scope).map((entry) => entry.time));
    if (last > 0) activity[home.chatId] = last;
  }
  const sessions = entries.map((entry) => ({ ...entry, sessionId: entry.id, ...sidebarSessionFacts(entry.projectId, entry.id) }));
  // A session with no 咕咕 identity yet has no DM to draw: it is not on the list.
  const rows: SidebarPinnedAgent[] = [];
  const represented = new Set<string>();
  for (const { session, home } of pinnedSidebarAgents(sessions, (entry) => sidebarAgentHome(entry, homes))) {
    if (!session.agentUserId || represented.has(session.agentUserId)) continue;
    represented.add(session.agentUserId);
    rows.push({
      agentUserId: session.agentUserId, sessionId: session.id, projectId: session.projectId,
      home: home ? { kind: home.kind, name: home.name, chatId: home.chatId } : null,
    });
  }
  // 依赖是序列化后的那一份:每次渲染新建的数组不算变化(publish 自己也只在变了时才通知)。
  const key = JSON.stringify(rows);
  useEffect(() => publishSidebarPinnedAgents(rows), [key]);
  const activityKey = JSON.stringify(activity);
  useEffect(() => publishSidebarRoomAgentActivity(activity), [activityKey]);
  return null;
});
