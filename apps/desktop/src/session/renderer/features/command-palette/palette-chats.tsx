import { useChatSummaries, useContactSummaries } from '@/lib/chatSummariesBridge';
import { besideLink, followLink } from '@/lib/guguLinks';
import { readIdentityDirectoryBridge } from '@/lib/identityDirectoryBridge';
import { hasOneToOneOfMine, openMessageSender } from '@/lib/openMessageSender';
import { readSelfIdentityBridge } from '@/lib/selfIdentityBridge';
import { UI_EVENTS } from '@/lib/uiEvents';
import { conversationLink } from '@gugu/core/shared/ui/guguLink';
import { projectGroupsStore } from '@renderer/features/projects/stores/project-groups-store';
import { rankPaletteMatches } from './palette-rank';

/** Conversations and people named by `query` in both search panels. `enabled` false: none, without ranking anything. */
export function useNameMatches(query: string, limit: number, enabled = true) {
  const summaries = useChatSummaries();
  const contacts = useContactSummaries();
  if (!enabled) return { chats: [], people: [] };
  const chats = rankPaletteMatches([...summaries].filter(([id, chat]) => !!chat.name
    && (chat.kind === 'topic' || (chat.kind === 'group' && !projectGroupsStore.rowProjectOfChat(id)))), query, ([, chat]) => [chat.name, chat.alias]).slice(0, limit);
  const named = new Map<string, { id: string; name: string }>(contacts.map(contact => [contact.id, contact]));
  for (const chat of summaries.values()) {
    const name = chat.alias || chat.name;
    if ((chat.kind === 'dm' || chat.kind === 'ai') && chat.peerUserId && name && !named.has(chat.peerUserId)) {
      named.set(chat.peerUserId, { id: chat.peerUserId, name });
    }
  }
  const people = rankPaletteMatches([...named.values()], query, (contact) => [contact.name]).slice(0, limit);
  return { chats, people };
}

/** A conversation found by name; `beside` (a Ctrl/Cmd pick): beside what the screen view shows, as its row's Ctrl/Cmd-click. */
export function openConversation(id: string, beside = false): void {
  followLink(beside ? besideLink(conversationLink(id)) : conversationLink(id));
}
/**
 * A person or agent found by name opens what their avatar opens: their 1:1 of mine (a person's DM, my agent's task), beside
 * on a Ctrl/Cmd pick (@@@one-to-one). Me, someone else's agent, and an identity the directory has not loaded yet: the card
 * (the last one is asked for, so the next pick knows it).
 */
export function openIdentity(id: string, beside = false): void {
  const directory = readIdentityDirectoryBridge();
  const row = directory?.getSnapshot()?.[id];
  if (!row) directory?.ensure([id]);
  if (hasOneToOneOfMine(id, row && { type: row.type, ownerUserId: row.owner_user_id }, readSelfIdentityBridge()?.getSnapshot()?.userId)) {
    openMessageSender({ kind: 'sender', userId: id }, beside);
    return;
  }
  window.dispatchEvent(new CustomEvent(UI_EVENTS.openContact, { detail: id }));
}
