import { useState } from 'react'
import type { ModelChange } from './ModelChangeReview'
import { useTranslation } from 'react-i18next'
import { chatDisplayName } from '@gugu/core/shared/ui/chatModels'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { useChatStore, type ChatContextValue } from '../../../store/chatContext'
import { useContactsStore } from '../../../store/contactsContext'
import { useToast } from '../../toastContext'
import { useMarkChatsRead } from '../../../hooks/useMarkChatsRead'
import { markChatUnread } from '../../../lib/messages/unreadReminder'
import { chatsInReadScope, conversationCanHide, hasUnreadInRows } from '@renderer/lib/conversation-row-menu'
import { directoryRows, useDeviceSessions, useDirectoryDevices } from '../../../session/renderer/lib/remote-sessions/session-directory'
import { nativeUnreadTargets } from '../../../lib/nativeUnreadTargets'
import { isOwnedAgentPeer } from '../../../lib/agents/ownedAgentConversation'
import { confirmOwnedAgentsArchive, shortNameList } from '../../../lib/archiveOwnedAgent'
import { rendererLogger } from '../../../lib/log'
import { ownedAgents } from '../../../lib/ownedAgents'
import { useReplica } from '../../../lib/replica'
import { messageForUser } from '../../../lib/userFacingError'
import type { GroupAgentRow } from '../chatList/groupAgentRows'
import { batchActions, type SelectedConversation } from './batchActions'

const log = rendererLogger('chat/batch')

/** A group session can have no DM. Check the live owner and profile for both kinds of row. */
function selectedAgent(
  chat: ChatItem | undefined, grouped: GroupAgentRow | undefined,
  identities: ChatContextValue['identitiesById'], profiles: ChatContextValue['profilesById'],
): Pick<SelectedConversation, 'agent' | 'onMachine'> {
  const unavailable = { agent: null, onMachine: false }
  const id = chat ? chat.peer_user_id : grouped?.agentId
  if (!id || (chat && chat.kind !== 'dm') || !isOwnedAgentPeer(id)) return unavailable
  const peer = identities[id]
  const profile = profiles[id]
  if (peer?.type !== 'agent' || peer.removed_at || !profile || profile.session_archived_at) return unavailable
  const name = chat ? chatDisplayName(chat, peer.display_name) : peer.display_name
  return { agent: { id, name: grouped ? `${name} · ${grouped.home.name}` : name }, onMachine: !!profile.device_id }
}

/**
 * The selected conversations as the batch bar sees them, and what each of its buttons does. Only the bar calls this: it
 * is mounted while selecting, so the list itself does not follow the contacts and session stores read here.
 */
export function useBatchConversationActions(selectedIds: readonly string[], groupAgents?: ReadonlyMap<string, GroupAgentRow>) {
  const { chats, identitiesById, profilesById, pinChat, setChatNotificationLevel, hideConversation } =
    useChatStore('chats', 'identitiesById', 'profilesById', 'pinChat', 'setChatNotificationLevel', 'hideConversation')
  const { removeOwnedAgent } = useContactsStore()
  // The list brings my agents without their profiles; this read does.
  useReplica(ownedAgents, [])
  const byId = new Map(chats.map((chat) => [chat.id, chat]))
  const devices = useDirectoryDevices()
  // A running session republishes its row with every streamed chunk: follow only which selected rows are unread.
  const nativeUnread = useDeviceSessions((live) => {
    const nativeRows = directoryRows(devices, live)
    return selectedIds.filter((id) => byId.has(id) && nativeUnreadTargets(nativeRows, chatsInReadScope(chats, id), false).length > 0)
  })
  const markRead = useMarkChatsRead()
  const { t } = useTranslation('messaging')
  const { toast } = useToast()

  const rows: SelectedConversation[] = []
  if (selectedIds.length > 0) {
    for (const id of selectedIds) {
      const chat = byId.get(id)
      const grouped = groupAgents?.get(id)
      if (!chat && !grouped) continue
      const scope = chat ? chatsInReadScope(chats, id) : []
      rows.push({
        id,
        sessionOnly: !chat,
        unread: hasUnreadInRows(scope) || nativeUnread.includes(id),
        pinned: !!chat?.is_pinned,
        muted: chat?.notification_level === 'none',
        canHide: !!chat && conversationCanHide(chat.kind),
        ...selectedAgent(chat, grouped, identitiesById, profilesById),
      })
    }
  }
  const actions = batchActions(rows)
  const [change, setChange] = useState<ModelChange | null>(null)
  const scope = new Map<string, GroupAgentRow>()
  for (const id of selectedIds) {
    const row = groupAgents?.get(id)
    if (row) scope.set(row.agentId, row)
  }
  const agentOnly = rows.length > 0 && rows.every(row => !!groupAgents?.has(row.id))

  /** Each row is written on its own, so one refusal leaves the others done; what failed is said once. */
  const writeEach = (ids: readonly string[], write: (id: string) => Promise<void>) => {
    void Promise.allSettled(ids.map(write)).then((results) => {
      const failed = results.flatMap((result) => result.status === 'rejected' ? [result.reason as unknown] : [])
      if (failed.length === 0) return
      log.error({ error: String(failed[0]), failed: failed.length, count: ids.length }, 'batch conversation write failed')
      toast(t('chatList.batchFailed', { count: failed.length }), 'error', messageForUser(failed[0]))
    })
  }

  const archive = async () => {
    try {
      const result = await confirmOwnedAgentsArchive(actions.archive.map(({ id, name }) => ({ id, name })), removeOwnedAgent)
      if (!result) return
      if (result.failed.length === 0) return toast(t('toast.archivedAgents', { ns: 'contacts', count: result.archived.length }), 'success')
      toast(t('toast.archiveAgentsPartial', { ns: 'contacts', archived: result.archived.length, count: actions.archive.length }), 'error',
        shortNameList(result.failed.map(({ agent, error }) => `· ${agent.name}: ${messageForUser(error)}`)).join('\n'))
    } catch (error) {
      log.error({ error: String(error) }, 'batch archive failed')
      toast(t('toast.deleteAgentFailed', { ns: 'contacts' }), 'error', messageForUser(error))
    }
  }

  return {
    actions,
    selected: rows.length,
    agentOnly, scope, change, setChange,
    toggleRead: () => {
      if (actions.read.mark === 'read') markRead(actions.read.ids)
      else for (const id of actions.read.ids) markChatUnread(id)
    },
    togglePin: () => writeEach(actions.pin.ids, (id) => pinChat(id, actions.pin.pinned)),
    toggleNotifications: () => writeEach(actions.notifications.ids, (id) => setChatNotificationLevel(id, actions.notifications.muted ? 'none' : 'all')),
    hide: () => { for (const id of actions.hide) hideConversation(id) },
    archive: () => void archive(),
  }
}

export type BatchConversationActions = ReturnType<typeof useBatchConversationActions>
