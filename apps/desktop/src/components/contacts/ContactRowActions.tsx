import { chatKey, personKey } from '@/lib/contactGrouping'
import { CategoryMenu } from './ContactCategoryActions'
import { CategoryName } from './CategoryName'
import { useState } from 'react'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { showModal } from '@renderer/lib/modal/modal-provider'
import { Menu } from '../ui/Menu'
import { MenuTableItems } from '../MenuTableItems'
import { AliasSheet } from './AliasSheet'
import { useContactsStore } from '../../store/contactsContext'
import { useChatStore } from '../../store/chatContext'
import { markChatUnread } from '@/lib/messages/unreadReminder'
import { useMarkChatsRead } from '../../hooks/useMarkChatsRead'
import { sessionMenu } from '@renderer/lib/session-menu'
import { chatsInReadScope, conversationMenu, hasUnreadInRows } from '@renderer/lib/conversation-row-menu'

// #3253 通讯录行的动作面：右键菜单（#886 起）+ hover 浮出的删除钮。
// 从 ContactsPanel 抽出，一是那个 god 文件行数被 CI 冻结，二是这两条路径本就是同一件事的两个入口。

// #886 联系人行右键菜单的入参。人、群、我的 agent 三种行共用:动作表不在这里 —— 人和群取会话那张
// (conversation-row-menu.ts),我的 agent 取会话(任务)那张(session-menu.ts),入口 `contacts`。
export interface ContactRowMenuActions {
  removeLabel: string
  /** A person (alias, remove contact) or my agent (rename, archive). Group rows pass `group` instead. */
  contact?: ContactUser
  /** A group row: its chat, my role in it (owner dissolves, a member leaves) and its name for the confirmation. */
  group?: { chatId: string; role?: string | null; name?: string | null }
  onStartChat?: () => void
  isPinned: boolean
  notifMuted: boolean
  onPin: () => void
  onToggleNotif: () => void
  /** Leave / dissolve a group, delete a contact, archive my agent: each handler asks its confirmation itself. */
  onRemove: () => void
}

// Agents keep their session actions and share the directory membership key.
function rowTarget(contact: ContactRowMenuActions['contact'], group: ContactRowMenuActions['group']) {
  if (group) return { member: chatKey(group.chatId) }
  if (contact?.type === 'agent') return { agent: contact, member: personKey(contact.id) }
  if (contact) return { person: contact, member: personKey(contact.id) }
  return {}
}

// #886 通讯录右键菜单:与聊天列表同一种 <Menu> 原语、同一张动作表。
export function ContactRowContextMenu({
  x,
  y,
  onClose,
  contact,
  group,
  onStartChat,
  isPinned,
  notifMuted,
  onPin,
  onToggleNotif,
  onRemove,
}: ContactRowMenuActions & { x: number; y: number; onClose: () => void }) {
  const { updateContactAlias, updateAgentProfile } = useContactsStore()
  const { chats } = useChatStore('chats')
  const markRead = useMarkChatsRead()
  const [sheet, setSheet] = useState<'alias' | 'category' | null>(null)
  const { agent, person, member } = rowTarget(contact, group)
  const chat = group ? chats.find((row) => row.id === group.chatId) : chats.find((row) => row.kind === 'dm' && row.peer_user_id === contact?.id)
  const hasUnread = chat ? hasUnreadInRows(chatsInReadScope(chats, chat.id)) : false
  if (sheet === 'category' && member) return <CategoryName members={[member]} onClose={onClose} />
  if (sheet === 'alias' && person) return <AliasSheet name={person.display_name} alias={person.alias} avatarUrl={person.avatar} seed={person.id} onSave={(alias) => updateContactAlias(person.id, alias)} onClose={onClose} />
  const common: Record<string, () => void> = {
    ...(onStartChat ? { 'open-chat': onStartChat } : {}),
    ...(chat ? { 'mark-read': () => markRead(chat.id), 'mark-unread': () => markChatUnread(chat.id) } : {}),
    pin: onPin,
    notifications: onToggleNotif,
  }
  const run: Record<string, () => void> = agent
    ? { ...common, rename: () => showModal('renameSessionModal', { sessionId: '', currentTitle: agent.display_name, rename: (name) => updateAgentProfile(agent.id, { name }) }), archive: onRemove }
    : { ...common, 'set-alias': () => setSheet('alias'), 'leave-group': onRemove, 'remove-contact': onRemove }
  const items = agent
    ? sessionMenu('contacts', { pinned: isPinned, sidebarPin: null, hasUnread, notificationsMuted: notifMuted }, keysOf(run))
    : conversationMenu(group ? 'contacts-group' : 'contacts', {
        kind: group ? 'group' : 'dm', hasUnread, pinned: isPinned, notificationsMuted: notifMuted, friend: person !== undefined,
        canLeave: group !== undefined && group.role !== 'owner',
      }, keysOf(run))
  return (
    <Menu x={x} y={y} onClose={onClose}>
      <MenuTableItems<string> items={items} testIdPrefix="contact-row" onAction={(id) => { if (id !== 'set-alias') onClose(); run[id]!() }}>
        {member && <CategoryMenu member={member} onCreate={() => setSheet('category')} />}
      </MenuTableItems>
    </Menu>
  )
}

/** The actions a handler map can run, as the tables take them. */
function keysOf<A extends string>(run: Record<string, () => void>): ReadonlySet<A> {
  return new Set(Object.keys(run) as A[])
}
