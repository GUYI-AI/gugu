import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { useChatStore } from '../store/chatContext'
import { useToast } from '../components/toastContext'
import { clearUnreadReminder } from '../lib/messages/unreadReminder'
import { markChatsRead } from '../lib/chatUnreadLocator'
import { chatsInReadScope } from '@renderer/lib/conversation-row-menu'
import { messageForUser } from '../lib/userFacingError'
import { rendererLogger } from '../lib/log'
import { nativeUnreadTargets } from '../lib/nativeUnreadTargets'
import { directoryDevices, directoryRows, liveDeviceSessions } from '../session/renderer/lib/remote-sessions/session-directory'
import { platform } from '../platform'
import { confirmDanger } from '../lib/confirmDanger'

const log = rendererLogger('chat/mark-read')

/** Both scoped and global row actions use the existing stream-watermark writer. */
export function useMarkChatsRead() {
  const { chats, markRead } = useChatStore('chats', 'markRead')
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  return useCallback((rootId?: string | readonly string[]) => {
    const scope = rootId === undefined ? chats : chatsInReadScope(chats, rootId)
    const apply = async () => {
      if (rootId === undefined) {
        const label = t('chatList.markAllRead')
        if (!await confirmDanger({ title: label, description: t('chatList.markAllReadConfirm'), confirmLabel: label })) return
      } else if ([rootId].flat().some(id => !scope.some(chat => chat.id === id))) {
        throw new Error('Conversation is not loaded')
      }
      for (const chat of scope) if (chat.marked_unread) clearUnreadReminder(chat.id)
      const devices = directoryDevices()
      const localDevice = platform.kind === 'electron' ? devices.find(device => device.is_current_device)?.device_id : undefined
      const nativeReads = nativeUnreadTargets(directoryRows(devices, liveDeviceSessions()), scope, rootId === undefined, localDevice)
      const { failedChats, error } = await markChatsRead({ chats: scope, nativeReads, markRead })
      if (failedChats > 0) toast(t('chatList.markAllReadPartial', { count: failedChats }), 'error', messageForUser(error))
    }
    void apply().catch((error: unknown) => {
      log.error({ error: String(error), chatId: rootId }, 'mark read failed')
      toast(t('chatList.markAllReadFailed'), 'error', messageForUser(error))
    })
  }, [chats, markRead, t, toast])
}
