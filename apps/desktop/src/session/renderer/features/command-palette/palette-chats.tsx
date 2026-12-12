import { useChatSummaries, useContactSummaries } from '@/lib/chatSummariesBridge';
import { besideLink, followLink } from '@/lib/guguLinks';
import { readIdentityDirectoryBridge, type IdentityDirectorySnapshot } from '@/lib/identityDirectoryBridge';
import { useEffect, useSyncExternalStore } from 'react';
import { hasOneToOneOfMine, openMessageSender } from '@/lib/openMessageSender';
import { readSelfIdentityBridge } from '@/lib/selfIdentityBridge';
import { UI_EVENTS } from '@/lib/uiEvents';
import { activityMs } from '@gugu/core/shared/ui/chatModels';
import { conversationLink } from '@gugu/core/shared/ui/guguLink';
import { rankPaletteMatches } from './palette-rank';

const noSubscribe = () => () => {};

/**
 * Conversations and people named by `query` in both search panels; a person is `agent` by the identity directory (the
 * one avatars read), so a finder can sort it with the agents. `enabled` false: none, without ranking anything.
 */
export function useNameMatches(query: string, limit: number, enabled = true) {
  const summaries = useChatSummaries();
  const contacts = useContactSummaries();
  const directory = readIdentityDirectoryBridge();
  const identities = useSyncExternalStore(directory?.subscribe ?? noSubscribe, () => directory?.getSnapshot() ?? null, () => null);
  const found = enabled ? nameMatches(summaries, contacts, identities, query, limit) : { chats: [], people: [] };
  const unknown = found.people.filter(person => !identities?.[person.id]).map(person => person.id).join();
  useEffect(() => { if (unknown) directory?.ensure(unknown.split(',')); }, [directory, unknown]);
  return found;
}

function nameMatches(summaries: ReturnType<typeof useChatSummaries>, contacts: ReturnType<typeof useContactSummaries>,
  identities: IdentityDirectorySnapshot | null, query: string, limit: number) {
  const chats = rankPaletteMatches([...summaries].filter(([, chat]) => !!chat.name
    && (chat.kind === 'topic' || chat.kind === 'group')), query, ([, chat]) => [chat.name, chat.alias]).slice(0, limit);
  const named = new Map<string, { id: string; name: string }>(contacts.map(contact => [contact.id, contact]));
  const recent = new Map<string, number>();
  for (const chat of summaries.values()) {
    const peer = chat.peerUserId;
    if (chat.kind !== 'dm' || !peer) continue;
    const name = chat.alias || chat.name;
    if (name && !named.has(peer)) named.set(peer, { id: peer, name });
    if (chat.hasMessages) recent.set(peer, Math.max(recent.get(peer) ?? 0, activityMs(chat.activityAt, null)));
  }
  const people = rankPaletteMatches([...named.values()], query, (contact) => [contact.name], {
    recentAt: contact => recent.get(contact.id) ?? 0,
  }).slice(0, limit)
    .map(person => ({ ...person, agent: identities?.[person.id]?.type === 'agent' }));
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
