import { useState, useSyncExternalStore } from 'react';
import { ChatPickSheet } from '@/components/chat/ChatPickSheet';
import { chatAvatar } from '@/components/chat/forwardMessageUtils';
import { Check } from '@/lib/icons';
import { pickSections } from '@/lib/pick/pickSections';
import { avatarFace } from '@/lib/pick/sources';
import { useChatStore } from '@/store/chatContext';
import { readSelfIdentityBridge } from '@/lib/selfIdentityBridge';
import { rpc } from '@renderer/lib/ipc';
import { log } from '@renderer/utils/logger';
import type { SessionTranslate } from '../app-consent';

export type UnreadBindingApi = Pick<typeof rpc.extensions, 'unreadBindingChoices' | 'setUnreadBinding'>;
const accountId = () => readSelfIdentityBridge()?.getSnapshot()?.userId ?? null;
const subscribeAccount = (listener: () => void) => readSelfIdentityBridge()?.subscribe(listener) ?? (() => {});
type Choices = NonNullable<Awaited<ReturnType<UnreadBindingApi['unreadBindingChoices']>>['data']>;

/** The common permission surface owns selection. No App page can invoke this editor. */
export function AppUnreadBindingSection(props: { extensionId: string; name: string; api: UnreadBindingApi; translate: SessionTranslate; disabled: boolean }) {
  const ownerId = useSyncExternalStore(subscribeAccount, accountId, () => null);
  return ownerId ? <UnreadBindingChooser key={`${ownerId}/${props.extensionId}/${props.name}`} {...props} ownerId={ownerId} /> : null;
}

function UnreadBindingChooser({ extensionId: appId, name, api, translate, disabled, ownerId }: {
  extensionId: string; name: string; api: UnreadBindingApi; translate: SessionTranslate; disabled: boolean; ownerId: string;
}) {
  const [choices, setChoices] = useState<Choices | null>(null);
  const { chats, identitiesById } = useChatStore('chats', 'identitiesById');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function open() {
    setBusy(true);
    try {
      const result = await api.unreadBindingChoices({ extensionId: appId, name });
      if (!result.success || !result.data || result.data.ownerId !== ownerId || accountId() !== ownerId) throw new Error('Conversation selection is unavailable');
      setChoices(result.data);
      setQuery(''); setError('');
    } catch (cause) {
      log.error('Could not read App unread binding choices', cause);
      if (accountId() === ownerId) setError(translate('apps.unreadBindingReadFailed'));
    } finally { setBusy(false); }
  }
  async function save(chatId: string | null) {
    setBusy(true);
    try {
      if (!choices || accountId() !== ownerId) throw new Error('Account changed');
      const result = await api.setUnreadBinding({ extensionId: appId, name, ownerId, authority: choices.authority, chatId });
      if (!result.success) throw new Error(result.error);
      if (accountId() === ownerId) { setChoices(null); setError(''); }
    } catch (cause) {
      log.error('Could not save App unread binding', cause);
      if (accountId() === ownerId) setError(translate('apps.unreadBindingFailed'));
    } finally { setBusy(false); }
  }
  return <>
    <button type="button" className="mk-link" disabled={disabled || busy} onClick={() => void open()} data-testid="app-unread-binding-choose">
      {translate('apps.unreadBindingChoose')}
    </button>
    {error && !choices ? <p role="alert">{error}</p> : null}
    {choices && !disabled ? <ChatPickSheet
      title={translate('apps.unreadBindingTitle')}
      testId="app-unread-binding-sheet"
      onClose={() => { if (!busy) setChoices(null); }}
      // One conversation: a tap binds it. Rows are drawn as every chat pick draws them; the bound one carries the menu's tick.
      single sections={pickSections([{ id: 'chats', items: choices.chats.filter(chat => chat.name.toLocaleLowerCase().includes(query.toLocaleLowerCase())).map(choice => {
        const chat = chats.find(({ id }) => id === choice.id);
        return { id: choice.id, name: choice.name, face: avatarFace(chat ? chatAvatar(chat, choice.name, identitiesById) : { name: choice.name, seed: choice.id }),
          badge: choice.id === choices.selected ? <Check size={14} aria-label={translate('apps.unreadBindingCurrent')} /> : undefined };
      }) }])}
      selected={new Set()} onToggle={id => { if (!busy) void save(id); }}
      query={query} onQuery={setQuery} placeholder={translate('apps.unreadBindingSearch')} empty={translate('apps.unreadBindingEmpty')}
      actionLabel="" onAction={() => {}} error={error}
      above={choices.selected ? <button type="button" className="mk-link" disabled={busy} onClick={() => void save(null)}>{translate('apps.unreadBindingRemove')}</button> : undefined}
    /> : null}
  </>;
}
