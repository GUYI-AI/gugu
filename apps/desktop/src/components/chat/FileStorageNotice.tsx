import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { formatAttachmentSize } from '@gugu/core/shared/ui/attachmentModels'
import { useAuth } from '../../store/auth'
import { useChatStore } from '../../store/chatContext'
import { notify, dismissNotice } from '../../lib/notices'
import { openApp } from '../appSlot/useOpenApp'
import { refreshFailure, useReplica } from '../../lib/replica'
import { transferBudgetText } from '../../lib/files/transferBudgetText'
import { fileStorageUsage } from './fileStorageUsage'

// Dismissal lasts until a verified healthy read, including when the composer remounts.
const viewers = new Map<string, number>()

/** Only the current group's managers query usage. This is metadata, never a file download. */
export function FileStorageNotice({ chatId }: { chatId: string }) {
  const { user } = useAuth()
  const { chats, messages } = useChatStore('chats', 'messages')
  const chat = chats.find(row => row.id === chatId)
  const allowed = !!user && chat?.kind === 'group' && (chat.my_role === 'owner' || chat.my_role === 'admin')
  const latest = messages.findLast(row => row.chat_id === chatId && row.content_type === 'attachment')?.id
  return allowed ? <ManagerStorageNotice key={`${user.id}:${chatId}`} userId={user.id} chatId={chatId} latest={latest} /> : null
}

function ManagerStorageNotice({ userId, chatId, latest }: { userId: string; chatId: string; latest?: string }) {
  const { t } = useTranslation('messaging')
  const key = `file-storage:${userId}:${chatId}`
  const usage = useReplica(fileStorageUsage, [chatId])
  const refreshPoint = useRef({ key, latest })
  useEffect(() => {
    const previous = refreshPoint.current
    refreshPoint.current = { key, latest }
    if (previous.key === key && previous.latest !== latest) {
      // Share an existing request/retry rather than canceling it and starting another one.
      void fileStorageUsage.refresh(chatId)
    }
  }, [key, latest, userId, chatId])

  useEffect(() => {
    viewers.set(key, (viewers.get(key) ?? 0) + 1)
    return () => {
      const remaining = (viewers.get(key) ?? 1) - 1
      if (remaining > 0) viewers.set(key, remaining)
      else {
        viewers.delete(key)
        dismissNotice(key)
      }
    }
  }, [key])

  const data = usage.state === 'value' ? usage.value : undefined
  // Said only once retries are over: a refusal that asking again cannot change. One card, whichever group met it.
  const failed = refreshFailure(usage)
  useEffect(() => {
    if (failed) {
      notify({ key: `file-storage-unreadable:${userId}`, title: () => t('attachmentView.storageUnreadable'),
        description: () => transferBudgetText(failed) ?? '', tier: 'error', ongoing: true })
    } else if (data) dismissNotice(`file-storage-unreadable:${userId}`)
  }, [data, failed, userId, t])
  useEffect(() => {
    // Missing data is unknown, and a failed refresh leaves the verified facts intact.
    if (!data) return
    if (!data.warning && !data.full) {
      dismissNotice(`${key}:full`)
      dismissNotice(`${key}:warning`)
      return
    }
    // One card per state: closing the warning does not keep the later 「full」 from showing. The sizes move with use, so the
    // words are read when drawn and the card is known by its key (lib/notices).
    const state = data.full ? 'full' : 'warning'
    dismissNotice(`${key}:${data.full ? 'warning' : 'full'}`)
    notify({
      key: `${key}:${state}`,
      title: () => t(data.full ? 'attachmentView.storageFull' : 'attachmentView.storageWarning', {
        used: formatAttachmentSize(data.used_and_reserved_bytes), limit: formatAttachmentSize(data.limit_bytes),
      }),
      tier: 'warning',
      ongoing: true,
      // The existing chat-folder route is also used by the header's Folder command.
      action: { label: t('attachmentView.manageFiles'), onClick: () => openApp('workspace', chatId) },
    })
  }, [data, key, chatId, t])
  return null
}
