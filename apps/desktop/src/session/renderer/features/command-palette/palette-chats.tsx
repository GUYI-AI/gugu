import { Command } from 'cmdk';
import { Hash, Users } from '@/lib/icons';
import { useChatSummaries, useContactSummaries } from '@/lib/chatSummariesBridge';
import { followLink } from '@/lib/guguLinks';
import { UI_EVENTS } from '@/lib/uiEvents';
import { conversationLink } from '@gugu/core/shared/ui/guguLink';
import { projectGroupsStore } from '@renderer/features/projects/stores/project-groups-store';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { PALETTE_ITEM_CLASS } from './palette-item-styles';
import { rankPaletteMatches } from './palette-rank';

/** Conversations and people named by `query` in both search panels. `enabled` false: none, without ranking anything. */
export function useNameMatches(query: string, limit: number, enabled = true) {
  const summaries = useChatSummaries();
  const contacts = useContactSummaries();
  if (!enabled) return { chats: [], people: [] };
  const chats = rankPaletteMatches([...summaries].filter(([id, chat]) => !!chat.name
    && (chat.kind === 'topic' || (chat.kind === 'group' && !projectGroupsStore.rowProjectOfChat(id)))), query, ([, chat]) => [chat.name, chat.alias]).slice(0, limit);
  const named = new Map<string, { id: string; name: string; chatId?: string }>(contacts.map(contact => [contact.id, contact]));
  for (const [chatId, chat] of summaries) {
    const name = chat.alias || chat.name;
    if ((chat.kind === 'dm' || chat.kind === 'ai') && chat.peerUserId && name && !named.has(chat.peerUserId)) {
      named.set(chat.peerUserId, { id: chat.peerUserId, name, chatId });
    }
  }
  const people = rankPaletteMatches([...named.values()], query, (contact) => [contact.name]).slice(0, limit);
  return { chats, people };
}

/** Contacts open their details; a retained private chat without a contact opens its existing conversation. */
export function openConversation(id: string): void { followLink(conversationLink(id)); }
export function openPerson(id: string, chatId?: string): void {
  if (chatId) openConversation(chatId);
  else window.dispatchEvent(new CustomEvent(UI_EVENTS.openContact, { detail: id }));
}

export function PaletteChatGroups({ query, groupClassName, onDone }: {
  query: string; groupClassName: string; onDone: () => void;
}) {
  const { translate } = useSessionMessages();
  const { chats, people } = useNameMatches(query, query.trim() ? 20 : 5);
  return (
    <>
      {(['group', 'topic'] as const).map(kind => {
        const rows = chats.filter(([, chat]) => chat.kind === kind);
        const Icon = kind === 'topic' ? Hash : Users;
        return rows.length > 0 && (
        <Command.Group key={kind} heading={translate(kind === 'topic' ? 'palette.topics' : 'palette.groups')} className={groupClassName}>
          {rows.map(([id, chat]) => (
            <Command.Item key={id} value={`chat:${id}`} className={PALETTE_ITEM_CLASS}
              onSelect={() => { onDone(); openConversation(id); }}>
              <Icon size={14} className="shrink-0 text-foreground/40" /><span className="flex-1 truncate">{chat.alias || chat.name}</span>
            </Command.Item>
          ))}
        </Command.Group>
        );
      })}
      {people.length > 0 && (
        <Command.Group heading={translate('palette.contacts')} className={groupClassName}>
          {people.map((contact) => (
            <Command.Item key={contact.id} value={`contact:${contact.id}`} className={PALETTE_ITEM_CLASS}
              onSelect={() => { onDone(); openPerson(contact.id, contact.chatId); }}>
              <Users size={14} className="shrink-0 text-foreground/40" /><span className="flex-1 truncate">{contact.name}</span>
            </Command.Item>
          ))}
        </Command.Group>
      )}
    </>
  );
}
