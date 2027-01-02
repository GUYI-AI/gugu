import { useReadContacts } from '@/hooks/useReadContacts';
import { useSyncExternalStore } from 'react';
import { useChatSummaries, useContactSummaries } from '@/lib/chatSummariesBridge';
import { besideLink, followLink } from '@/lib/guguLinks';
import { readIdentityDirectoryBridge } from '@/lib/identityDirectoryBridge';
import { openMessageSender } from '@/lib/openMessageSender';
import { canOpenPrivateChat, heldOpenable } from '@/lib/people/privateChat';
import { agentConversationOf } from '@/lib/ownedAgentConversation';
import type { PickItem } from '@/lib/pick/pickSections';
import { conversationItems } from '@/lib/pick/sources';
import { readSelfIdentityBridge } from '@/lib/selfIdentityBridge';
import { useSidebarPinnedAgents } from '@/lib/sidebarChatsBridge';
import { oneListShows, useAgentHomes } from '@/lib/sidebarOneList';
import { UI_EVENTS } from '@/lib/uiEvents';
import { ChatFace, OtherDevice, PersonFace } from '@renderer/features/global-search/search-panel-parts';
import type { ChatKind } from '@gugu/core/shared/types/chat';
import { activityMs, isChatListed } from '@gugu/core/shared/ui/chatModels';
import { conversationLink } from '@gugu/core/shared/ui/guguLink';

const noSubscribe = () => () => {};
const useIdentities = () => {
  const directory = readIdentityDirectoryBridge();
  return useSyncExternalStore(directory?.subscribe ?? noSubscribe, () => directory?.getSnapshot() ?? null, () => null);
};

/** A row of either finder: `agent` by the identity directory (the one avatars read), so a finder can sort it with the agents. */
export type FoundItem = PickItem & { agent?: boolean; open: (beside: boolean) => void };

/** Every conversation and contact, for both finders to look among: one list, ❌ each its own. `searching`: a name is being
 * looked for, so my contacts are read (@@@contacts-read-on-show). */
export function useNamedItems(searching = false): { conversations: FoundItem[]; people: FoundItem[] } {
  const summaries = useChatSummaries();
  useReadContacts(searching);
  const contacts = useContactSummaries();
  const identities = useIdentities();
  const named = new Map(contacts.map(contact => [contact.id, contact]));
  const recent = new Map<string, number>();
  for (const chat of summaries.values()) {
    const peer = chat.peerUserId;
    if (chat.kind !== 'dm' || !peer) continue;
    const name = chat.alias || chat.name;
    if (name && !named.has(peer)) named.set(peer, { id: peer, name });
    if (chat.hasMessages) recent.set(peer, Math.max(recent.get(peer) ?? 0, activityMs(chat.activityAt, null)));
  }
  const person = (id?: string) => ({ agent: identities?.[id ?? '']?.type === 'agent', badge: id && <OtherDevice agentId={id} /> });
  return {
    conversations: conversationItems([...summaries].filter(([, chat]) => !!(chat.alias || chat.name)), (id, chat, name) => (size) =>
      <ChatFace chatId={id} name={name} topic={chat.kind === 'topic'} peerId={chat.kind === 'dm' ? chat.peerUserId : null} size={size} />)
      // My agent's conversation is its task.
      .map((item) => ({ ...item, ...person(item.sameAs), open: (beside) => item.sameAs && agentConversationOf('dm', item.sameAs) ? openIdentity(item.sameAs, beside) : openConversation(item.id, beside) })),
    people: [...named.values()].map(({ id, name }) => ({ id, name, recentAt: recent.get(id), sameAs: id, face: (size) => <PersonFace userId={id} name={name} size={size} />, ...person(id), open: (beside) => openIdentity(id, beside) })),
  };
}

/** The conversations the sidebar's list has a row for, by its own rule (oneListShows). */
export function useSidebarConversations(): ReadonlySet<string> {
  const chats = [...useChatSummaries()].map(([id, chat]) => ({ id, kind: chat.kind as ChatKind, status: chat.status ?? 'active', hidden: chat.hidden, peer_user_id: chat.peerUserId,
    source_chat_id: chat.sourceChatId, last_message_at: chat.hasMessages ? chat.activityAt : null, first_unread: chat.firstUnread, calls: chat.calls, is_pinned: chat.pinned }));
  const homes = useAgentHomes(chats, useSidebarPinnedAgents());
  const identitiesById = useIdentities() ?? {};
  return new Set(chats.filter((chat) => !chat.hidden && oneListShows(chat, isChatListed(chat, { identitiesById }), homes)).map((chat) => chat.id));
}

/** A conversation found by name; `beside` (a Ctrl/Cmd pick): beside what the screen view shows, as its row's Ctrl/Cmd-click. */
function openConversation(id: string, beside = false): void {
  followLink(beside ? besideLink(conversationLink(id)) : conversationLink(id));
}
/**
 * A person or agent found by name opens what their avatar opens: their 1:1 of mine (a person's DM, my agent's task), beside
 * on a Ctrl/Cmd pick (@@@open-to-me). Me, an agent not open to me, and an identity the directory has not loaded yet: the
 * card (what is not loaded is asked for, so the next pick knows it).
 */
function openIdentity(id: string, beside = false): void {
  const directory = readIdentityDirectoryBridge();
  const row = directory?.getSnapshot()?.[id];
  const openable = heldOpenable(id);
  if (!row || (row.type === 'agent' && openable === undefined)) directory?.ensure([id]);
  if (canOpenPrivateChat(row && { id, type: row.type, openable }, readSelfIdentityBridge()?.getSnapshot()?.userId)) {
    openMessageSender({ kind: 'sender', userId: id }, beside);
    return;
  }
  window.dispatchEvent(new CustomEvent(UI_EVENTS.openContact, { detail: id }));
}
