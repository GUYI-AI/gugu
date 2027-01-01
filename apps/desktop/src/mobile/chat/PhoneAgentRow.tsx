import { useTranslation } from 'react-i18next'
import { MenuTableItems } from '@/components/MenuTableItems'
import { useToast } from '@/components/toastContext'
import { Menu } from '@/components/ui/Menu'
import { useRowContextMenu } from '@/hooks/useRowContextMenu'
import { confirmOwnedAgentArchive } from '@/lib/agents/archiveOwnedAgent'
import { rendererLogger } from '@/lib/log'
import { messageForUser } from '@/lib/userFacingError'
import { useChatStore } from '@/store/chatContext'
import { useContactsStore } from '@/store/contactsContext'
import type { MenuTableItem } from '@/session/shared/menu-table'
import { agentChatRow } from './phone-agent-pins'
import { PhoneAgentMenuItem } from './PhoneRoomMenu'

type Action = 'mention' | 'pin' | 'archive'

/**
 * An agent's row in a phone drawer, with its long-press menu: 提及 (where the drawer has a draft to put it in),
 * 置顶 (an agent with a conversation), 归档 (my own agent). A row with none of the three has no menu.
 */
export function PhoneAgentRow({ agentUserId, mine, mention, onArchive, ...item }: Omit<Parameters<typeof PhoneAgentMenuItem>[0], 'onLongPress' | 'pinned' | 'menuOpen'> & {
  agentUserId: string | null | undefined
  mine: boolean
  mention?: () => void
  /** 归档 was picked: the drawer gets out of the confirmation's way and comes back once `archive` settles. */
  onArchive: (archive: () => Promise<void>) => void
}) {
  const { t } = useTranslation('contacts')
  const { toast } = useToast()
  const { chats, pinChat } = useChatStore('chats', 'pinChat')
  const { removeOwnedAgent } = useContactsStore()
  const menu = useRowContextMenu()
  const chat = agentChatRow(chats, agentUserId)
  const pinned = Boolean(chat?.is_pinned)
  const items: MenuTableItem<Action>[] = [
    ...(mention ? [{ id: 'mention', label: { ns: 'agents', key: 'cardActions.mention' }, icon: 'mention' } as const] : []),
    ...(chat ? [{ id: 'pin', label: { ns: 'messaging', key: pinned ? 'chatList.unpin' : 'chatList.pin' }, icon: pinned ? 'unpin' : 'pin' } as const] : []),
    ...(mine && agentUserId ? [{ id: 'archive', label: { ns: 'session', key: 'session.archiveTaskTitle' }, icon: 'archive' } as const] : []),
  ]
  const run: Record<Action, () => void> = {
    mention: () => mention?.(),
    pin: () => {
      pinChat(chat!.id, !pinned).catch((error: unknown) => toast(t('chatArea.management.pinFailed', { ns: 'messaging', reason: messageForUser(error) }), 'error'))
    },
    archive: () => onArchive(async () => {
      try {
        const archived = await confirmOwnedAgentArchive(agentUserId!, item.name, removeOwnedAgent)
        if (archived) toast(t(archived), 'success')
      } catch (error) {
        rendererLogger('mobile/agent-drawer').error({ error, agentUserId }, 'archive agent failed')
        toast(t('toast.deleteAgentFailed'), 'error', messageForUser(error))
      }
    }),
  }
  return <>
    {menu.menuPos && <Menu {...menu.menuPos} onClose={menu.closeMenu}>
      <MenuTableItems items={items} testIdPrefix="phone-agent" onAction={id => { menu.closeMenu(); run[id]() }} />
    </Menu>}
    <PhoneAgentMenuItem {...item} pinned={pinned} menuOpen={!!menu.menuPos} onLongPress={items.length ? menu.openMenu : undefined} />
  </>
}
