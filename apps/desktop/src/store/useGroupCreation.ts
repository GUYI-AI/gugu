import { useCallback } from 'react'
import { createOptimisticGroupChat } from '@gugu/core/shared/ui/chatModels'
import type { ToastType } from '../components/toastContext'
import { i18n } from '../i18n'
import { chatService } from '../lib/chat'
import type { ListPatch } from './chatListState'

export function useGroupCreation({ userId, loadChats, patchList, toast }: {
  userId: string | null
  loadChats: () => Promise<unknown>
  patchList: (change: ListPatch) => void
  toast: (message: string, type?: ToastType) => void
}) {
  return useCallback(async (name: string, memberIds: string[], groupPrompt?: string | null, chatId?: string): Promise<string> => {
    if (!userId) throw new Error('Not authenticated')
    const result = await chatService.createGroupChat(name, userId, memberIds, groupPrompt, chatId)
    if (result.invitation_errors.length) {
      toast(i18n.t('createGroup.invitesFailed', { ns: 'contacts', count: result.invitation_errors.length }), 'error')
    } else if (result.invitations.length) {
      toast(i18n.t('createGroup.invitesSent', { ns: 'contacts', count: result.invitations.length }), 'success')
    }
    await loadChats()
    patchList({ kind: 'add', row: createOptimisticGroupChat(result.chat_id, name) })
    return result.chat_id
  }, [userId, loadChats, patchList, toast])
}
