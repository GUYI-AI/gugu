import { computed } from 'mobx';
import { chatOfEntry, type ScreenBlockContent } from '@renderer/app/screen-layout';
import type { ChatSummary } from '@/lib/chatSummariesBridge';
import { sessionAgentBindings } from '@renderer/features/sessions/stores/session-agent-bindings';
import { sidebarStore } from '@renderer/lib/stores/app-state-ref';
import { agentFamilies, myAgentsInChat, type ChatAgentEntry, type ChatAgentScope } from './chat-agents';
import { viewAnchor, type InnerSidebarRoomAnchor, type InnerSidebarView } from './inner-sidebar-anchor';

// 哪些智能体住在哪个群里(#2599),以及一屏的入口是哪个群:内层侧栏和导航(从群的屏里点开它的智能体)读同一份。

/** 侧栏里我的每一条会话,带上它背后的 agent(同 SidebarSessionItem 认身份的两条腿)。 */
export function mySidebarAgents(): ChatAgentEntry[] {
  const items = [...[...sidebarStore.placement.nodeById.values()].map(({ item }) => item), ...sidebarStore.unplacedRemoteEntries];
  return items.map((item) => ({
    id: item.id,
    projectId: item.projectId,
    parentSessionId: item.parentSessionId,
    time: item.time,
    createdAt: item.createdAt,
    presentation: item.presentation,
    unseen: item.unseen,
    hostOnline: item.hostOnline,
    agentUserId:
      sessionAgentBindings.bindingFor(item.id)?.agentUserId ??
      sidebarStore.remoteSession(item.projectId, item.id)?.summary.agent?.userId,
    bornInChatId: item.bornInChatId ?? null,
  }));
}

function isRoomChat(chatId: string, summaries: ReadonlyMap<string, ChatSummary>): boolean {
  const kind = summaries.get(chatId)?.kind;
  return kind === 'group' || kind === 'topic';
}

/** Groups own their agents; folders only decide where they work. */
export function chatScope(
  anchor: InnerSidebarRoomAnchor,
  summaries: ReadonlyMap<string, ChatSummary>,
): ChatAgentScope {
  return { bornHere: (chatId) => chatId === anchor.chatId || summaries.get(chatId)?.sourceChatId === anchor.chatId };
}

/**
 * The group an agent lives in (#2599: where it was created; created in a topic = that topic's group, as chatScope), as I
 * see it: null when that is not a group in my chat list (I am no longer in it, or it was not created in a group).
 */
export function homeGroupOf(bornInChatId: string | null | undefined, summaries: ReadonlyMap<string, ChatSummary>): { chatId: string; name: string } | null {
  const born = bornInChatId ? summaries.get(bornInChatId) : undefined;
  if (!bornInChatId || !born) return null;
  const chatId = born.kind === 'topic' && born.sourceChatId ? born.sourceChatId : bornInChatId;
  const group = summaries.get(chatId);
  return group?.kind === 'group' ? { chatId, name: group.alias || group.name || '' } : null;
}

/** The group my agent lives in (homeGroupOf of its newest top-level session on my machines); null = not known here. */
export function agentHomeGroup(agentUserId: string, summaries: ReadonlyMap<string, ChatSummary>): { chatId: string; name: string } | null {
  const own = sidebarFamilies.get().topLevelOf.get(agentUserId)?.[0];
  return own ? homeGroupOf(own.bornInChatId, summaries) : null;
}

/** 侧栏里我的会话与它们的父子,数据变了才重编一遍(这一列每次渲染都要读;在跑的 agent 每跳一下状态它就重画一次)。 */
export const sidebarFamilies = computed(() => agentFamilies(mySidebarAgents()));

/**
 * 一屏的入口(screen-layout `entry`,左边那一行的 contentKey)是群:这一屏的内层侧栏挂在它上面 ——
 * 从它里面点开的智能体、切走再回来摆回的那一屏都是。入口是会话、私聊、App = null。
 */
export function roomOfEntry(entry: string | null, summaries: ReadonlyMap<string, ChatSummary>): InnerSidebarRoomAnchor | null {
  const id = chatOfEntry(entry);
  return id ? viewAnchor(chatViewOf(id, summaries)) : null;
}

/** The home listed beside content, shared by screen rendering and split eligibility. */
export function homeRoomOfContent(
  content: ScreenBlockContent | undefined,
  summaries: ReadonlyMap<string, ChatSummary>,
  unlistedSource: (chatId: string) => string | null = () => null,
): InnerSidebarRoomAnchor | null {
  switch (content?.kind) {
    case 'chat':
    case 'chat-app':
      return viewAnchor(chatViewOf(content.chatId, summaries, unlistedSource));
    case 'session':
      return homeRoomOfSession(content.sessionId, summaries);
    default:
      return null;
  }
}

/**
 * The group a task lives in: the column that lists it (myAgentsInChat, #2599) read the other way. Decided by its
 * top-level session (a fork stays with its parent): the group or topic where it was created.
 */
function homeRoomOfSession(sessionId: string, summaries: ReadonlyMap<string, ChatSummary>): InnerSidebarRoomAnchor | null {
  const { byId } = sidebarFamilies.get();
  let entry = byId.get(sessionId);
  const seen = new Set<string>();
  while (entry?.parentSessionId && byId.has(entry.parentSessionId) && !seen.has(entry.id)) {
    seen.add(entry.id);
    entry = byId.get(entry.parentSessionId);
  }
  if (!entry) return null;
  const birth = entry.bornInChatId;
  return birth && isRoomChat(birth, summaries) ? viewAnchor(chatViewOf(birth, summaries)) : null;
}

/** 这条会话住在这个群里:列在它那一列的「智能体」里。 */
export function roomListsSession(room: InnerSidebarRoomAnchor, sessionId: string, summaries: ReadonlyMap<string, ChatSummary>): boolean {
  return myAgentsInChat(sidebarFamilies.get().entries, chatScope(room, summaries)).some((entry) => entry.id === sessionId);
}

/**
 * A chat as the inner column reads it: a topic stands in its source line's column (its group), as its own row.
 * A topic the reader has not joined has no summary; `unlistedSource` gives its source line (the inner column reads it from readableTopic).
 */
export function chatViewOf(
  chatId: string,
  summaries: ReadonlyMap<string, ChatSummary>,
  unlistedSource: (chatId: string) => string | null = () => null
): InnerSidebarView & { kind: 'chat' } {
  const summary = summaries.get(chatId);
  const room = summary ? (summary.kind === 'topic' ? summary.sourceChatId : null) : unlistedSource(chatId);
  if (!room) return { kind: 'chat', chatId, chatKind: summary?.kind ?? null };
  return { kind: 'chat', chatId, chatKind: summaries.get(room)?.kind ?? null, roomChatId: room };
}
