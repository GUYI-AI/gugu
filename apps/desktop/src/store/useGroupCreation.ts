import { useCallback } from 'react'
import { resourceLimitMessage } from '@gugu/core/cloud/resourceLimit'
import { resourceUsage } from '../lib/usage/resources'
import { createOptimisticGroupChat } from '@gugu/core/shared/ui/chatModels'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import type { ToastType } from '../components/toastContext'
import { i18n } from '../i18n'
import { chatService } from '../lib/chat'

export function useGroupCreation({ userId, opened, toast }: {
  userId: string | null
  /** It exists now: drawn at once. */
  opened: (chat: ChatItem) => void
  toast: (message: string, type?: ToastType, description?: string) => void
}) {
  return useCallback(async (name: string, memberIds: string[], groupPrompt?: string | null, chatId?: string, confirmed?: boolean): Promise<string> => {
    if (!userId) throw new Error('Not authenticated')
    const result = await chatService.createGroupChat(name, userId, memberIds, groupPrompt, chatId, confirmed)
    void resourceUsage.refresh(null)
    if (result.invitation_errors.length) {
      const reasons = result.invitation_errors.map(row => resourceLimitMessage(row.error)).filter(Boolean)
      toast(i18n.t('createGroup.invitesFailed', { ns: 'contacts', count: result.invitation_errors.length }), 'error',
        [...new Set(reasons)].join('\n') || undefined)
    } else if (result.invitations.length) {
      toast(i18n.t('createGroup.invitesSent', { ns: 'contacts', count: result.invitations.length }), 'success')
    }
    opened(createOptimisticGroupChat(result.chat_id, name))
    return result.chat_id
  }, [userId, opened, toast])
}
