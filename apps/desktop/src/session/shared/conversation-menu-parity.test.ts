import { expect, it } from 'vitest';
import { conversationMenu, personalConversationMenu, type ConversationRowAction } from '@renderer/lib/conversation-row-menu';

const actions = new Set<ConversationRowAction>(['mark-read', 'mark-unread', 'pin', 'notifications', 'mark-topics-read']);
it.each([true, false])('uses the same action order, availability and icons in every conversation menu (pinned: %s)', (pinned) => {
  for (const hasUnread of [true, false]) for (const notificationsMuted of [true, false]) {
    const state = { hasUnread, pinned, notificationsMuted };
    const list = personalConversationMenu({ ...state, canHide: false });
    expect(list).toMatchObject([
      { id: 'pin', icon: pinned ? 'unpin' : 'pin', label: { key: pinned ? 'chatList.unpin' : 'chatList.pin' } },
      { id: hasUnread ? 'mark-read' : 'mark-unread', icon: hasUnread ? 'read' : 'unread', label: { key: hasUnread ? 'chatList.markRead' : 'chatList.markUnread' } },
      { id: 'notifications', label: { key: notificationsMuted ? 'chatList.enableNotifications' : 'chatList.disableNotifications' } },
    ]);
    expect(conversationMenu('contacts-group', { ...state, kind: 'group' }, actions)).toEqual(list);
    const popup = conversationMenu('topic-popup', { ...state, kind: 'topic' }, actions);
    expect(popup.slice(0, -1)).toEqual(list.slice(0, 2));
    expect(popup.at(-1)?.id).toBe('mark-topics-read');
  }
});

it('omits read for a contact without a chat but catches a missing unread handler', () => {
  const handlers = new Set<ConversationRowAction>(['open-chat', 'pin', 'notifications']);
  expect(conversationMenu('contacts', { kind: 'dm', hasUnread: false }, handlers).map(row => row.id))
    .toEqual(['open-chat', 'pin', 'notifications']);
  expect(() => conversationMenu('contacts', { kind: 'dm', hasUnread: true }, handlers)).toThrow('mark-read');
});

it('offers a friend\'s DM row 设置备注 in its 更多, as the contacts row does', () => {
  const state = { canHide: true, hasUnread: false };
  expect(personalConversationMenu({ ...state, canSetAlias: true }).find((row) => row.id === 'set-alias')).toEqual(
    conversationMenu('contacts', { kind: 'dm', hasUnread: false, friend: true },
      new Set<ConversationRowAction>(['open-chat', 'set-alias', 'pin', 'mark-unread', 'notifications', 'remove-contact'])).find((row) => row.id === 'set-alias'));
  expect(personalConversationMenu(state).some((row) => row.id === 'set-alias')).toBe(false);
});
