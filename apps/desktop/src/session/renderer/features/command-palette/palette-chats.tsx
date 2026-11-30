import { Command } from 'cmdk';
import { Hash, Users } from '@/lib/icons';
import { useChatSummaries, useContactSummaries } from '@/lib/chatSummariesBridge';
import { besideLink, followLink } from '@/lib/guguLinks';
import { readIdentityDirectoryBridge } from '@/lib/identityDirectoryBridge';
import { openMessageSender } from '@/lib/openMessageSender';
import { readSelfIdentityBridge } from '@/lib/selfIdentityBridge';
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
 * A person or agent found by name opens what their avatar opens (#4235): a person's DM, my agent's task, beside on a
 * Ctrl/Cmd pick. Someone else's agent has no 1:1 of mine (that DM is refused): its profile card, as a plain avatar click.
 */
export function openIdentity(id: string, beside = false): void {
  const identity = readIdentityDirectoryBridge()?.getSnapshot()?.[id];
  if (identity?.type === 'agent' && identity.owner_user_id !== readSelfIdentityBridge()?.getSnapshot()?.userId) {
    window.dispatchEvent(new CustomEvent(UI_EVENTS.openContact, { detail: id }));
    return;
  }
  openMessageSender({ kind: 'sender', userId: id }, beside);
}

export function PaletteChatGroups({ query, groupClassName, onDone, beside }: {
  query: string; groupClassName: string; onDone: () => void;
  /** Whether the pick being made was a Ctrl/Cmd one (cmdk's onSelect carries no event). */
  beside: () => boolean;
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
              onSelect={() => { onDone(); openConversation(id, beside()); }}>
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
              onSelect={() => { onDone(); openIdentity(contact.id, beside()); }}>
              <Users size={14} className="shrink-0 text-foreground/40" /><span className="flex-1 truncate">{contact.name}</span>
            </Command.Item>
          ))}
        </Command.Group>
      )}
    </>
  );
}
