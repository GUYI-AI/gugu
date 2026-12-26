import { useRef, useState } from 'react'
import { chatDisplayName } from '@gugu/core/shared/ui/chatModels'
import type { ChatItem, NotificationLevel } from '@gugu/core/shared/types/chat'
import { useTranslation } from 'react-i18next'
import { useChatStore } from '../../store/chatContext'
import { useContactsStore } from '../../store/contactsContext'
import { useToast } from '../toastContext'
import { markChatUnread } from '@/lib/messages/unreadReminder'
import { useMarkChatsRead } from '../../hooks/useMarkChatsRead'
import { chatsInReadScope, conversationCanHide, hasUnreadInRows, personalConversationMenu, type PersonalConversationAction } from '@renderer/lib/conversation-row-menu'
import { directoryRows, useDirectoryDevices, useLiveDeviceSessions } from '../../session/renderer/lib/remote-sessions/session-directory'
import { nativeUnreadTargets } from '../../lib/nativeUnreadTargets'
import { confirmOwnedAgentArchive } from '../../lib/archiveOwnedAgent'
import { rendererLogger } from '../../lib/log'
import { messageForUser } from '../../lib/userFacingError'
import { EyeOffPhone, MoreHorizontal } from '@/lib/icons'
import { Menu, MenuFold, MenuItem, MenuSeparator } from '../ui/Menu'
import { menuTableIcon, menuTableLabel } from '../menuTablePresentation'
import { showModal } from '@renderer/lib/modal/modal-provider'
import { isOwnedAgentPeer } from '../../lib/agents/ownedAgentConversation'
import { useContact, useMyAgent } from '../../hooks/useContact'
import { AliasSheet } from '../contacts/AliasSheet'

const log = rendererLogger('chat/row-menu')

type ChatRowContextMenuProps = {
  x: number
  y: number
  chat: ChatItem
  mobile?: boolean
  onClose: () => void
  onPin: () => void
  /** #2548 given only for an agent row pinned to the desktop one list: the menu offers 取消固定到左侧栏. */
  onUnpinFromSidebar?: () => void
  /** Given only while the conversation is a block of a split screen: the menu offers 取消并排. */
  onLeaveSplit?: () => void
  /** Given only where the conversation can open in a window of its own (desktop): the menu offers 在新窗口打开. */
  onOpenInWindow?: () => void
  onSetNotificationLevel: (level: NotificationLevel) => void
  onHide: () => void
  /** Given only in a list that can select several conversations: the menu offers 多选. */
  onSelect?: () => void
}

/** A chat-list row's menu (desktop right-click, phone long-press). Explicit hide callback prevents a personal menu from accidentally invoking group archival. */
export function ChatRowContextMenu({ chat, mobile = false, onPin, onUnpinFromSidebar, onLeaveSplit, onOpenInWindow, onSetNotificationLevel, onHide, onSelect, ...menu }: ChatRowContextMenuProps) {
  const { chats, identitiesById, profilesById } = useChatStore('chats', 'identitiesById', 'profilesById')
  const nativeRows = directoryRows(useDirectoryDevices(), useLiveDeviceSessions())
  const { removeOwnedAgent, updateAgentProfile, updateContactAlias } = useContactsStore()
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  const markRead = useMarkChatsRead()
  const peer = chat.peer_user_id ? identitiesById[chat.peer_user_id] : undefined
  const agent = chat.kind === 'dm' && peer?.type === 'agent'
  // Rename and archive are for an agent of mine as the owned agent entry says: not the retired assistant, whose chat stays an archive to read.
  const ownedAgent = agent && isOwnedAgentPeer(peer.id) && !peer.removed_at ? peer : undefined
  // Whether it is archived already is in its profile, which the list does not bring: the menu reads it. Until then the item
  // keeps its place, disabled.
  const { agent: activeAgent } = useMyAgent(ownedAgent?.id)
  const archive = !ownedAgent ? undefined : activeAgent ? 'ready' as const : profilesById[ownedAgent.id] ? undefined : 'unread' as const
  const name = chatDisplayName(chat, peer?.display_name)
  // A person who is my friend (a non-friend has no alias to set); offered once my name for them is read, ❌ an empty box
  // over a name not read yet.
  const friend = useContact(chat.kind === 'dm' && peer?.type === 'human' ? peer.id : null)
  const [aliasOpen, setAliasOpen] = useState(false)
  // Choosing a row also asks the menu to close, which unmounts this component: 「设置备注」 swallows that one request and
  // the sheet's own close ends it.
  const aliasOpening = useRef(false)
  const scope = chatsInReadScope(chats, chat.id)
  const onAction = (action: PersonalConversationAction) => {
    if (action === 'mark-read') markRead(chat.id)
    else if (action === 'mark-unread') markChatUnread(chat.id)
    else if (action === 'pin') onPin()
    else if (action === 'unpin-from-sidebar') onUnpinFromSidebar!()
    else if (action === 'leave-split') onLeaveSplit!()
    else if (action === 'open-window') onOpenInWindow!()
    else if (action === 'notifications') onSetNotificationLevel(chat.notification_level === 'none' ? 'all' : 'none')
    else if (action === 'hide-chat') onHide()
    else if (action === 'select') onSelect!()
    else if (action === 'set-alias') { aliasOpening.current = true; setAliasOpen(true) }
    else if (action === 'rename-agent' && ownedAgent) showModal('renameSessionModal', {
      sessionId: '',
      currentTitle: ownedAgent.display_name,
      rename: (name) => updateAgentProfile(ownedAgent.id, { name }),
      labels: {
        title: t('agentName.editAction', { ns: 'contacts' }),
        field: t('agentName.label', { ns: 'contacts' }),
      },
    })
    // My agent's archive, through the one agent archive confirmation (lib/archiveOwnedAgent), as contacts and its settings.
    else if (action === 'archive' && activeAgent) {
      void confirmOwnedAgentArchive(activeAgent.id, name, removeOwnedAgent).then((archived) => {
        if (archived) toast(t(archived, { ns: 'contacts' }), 'success')
      }, (error: unknown) => {
        log.error({ error: String(error), chatId: chat.id }, 'archive agent failed')
        toast(t('toast.deleteAgentFailed', { ns: 'contacts' }), 'error', messageForUser(error))
      })
    }
  }
  const state = {
    canHide: conversationCanHide(chat.kind), pinned: chat.is_pinned, pinnedToSidebar: onUnpinFromSidebar !== undefined,
    notificationsMuted: chat.notification_level === 'none', canRenameAgent: ownedAgent !== undefined, archive,
    hasUnread: hasUnreadInRows(scope) || nativeUnreadTargets(nativeRows, scope, false).length > 0,
    inSplit: onLeaveSplit !== undefined, canOpenWindow: onOpenInWindow !== undefined, canSelect: onSelect !== undefined,
    canSetAlias: friend !== undefined && friend.alias !== undefined,
  }
  const items = personalConversationMenu(state)
  const row = (item: typeof items[number]) => {
    const Icon = menuTableIcon(item.icon)
    return <MenuItem key={item.id} icon={mobile && item.id === 'hide-chat' ? <EyeOffPhone size={20} /> : <Icon size={15} />} danger={item.danger} disabled={item.disabled}
      className={mobile ? 'gg-phone-chat-row-menu-item' : undefined}
      data-testid={`conversation-row-${item.id}`}
      onClick={() => { if (item.id !== 'set-alias') menu.onClose(); onAction(item.id) }}>{menuTableLabel(item.label)}</MenuItem>
  }
  if (aliasOpen && friend) return <AliasSheet name={friend.display_name} alias={friend.alias} avatarUrl={friend.avatar} seed={friend.id}
    onSave={(alias) => updateContactAlias(friend.id, alias)} onClose={menu.onClose} />
  return <Menu {...menu} onClose={() => { if (!aliasOpening.current || (aliasOpen && !friend)) menu.onClose() }}>
    {items.filter(item => !item.fold && !item.danger).map(row)}
    {items.some(item => item.fold) ? <MenuFold icon={<MoreHorizontal size={15} />} label={t('message.actions.more')} data-testid="conversation-row-more">{items.filter(item => item.fold).map(row)}</MenuFold> : null}
    {items.some(item => item.danger) && <MenuSeparator />}
    {items.filter(item => item.danger).map(row)}
  </Menu>
}
