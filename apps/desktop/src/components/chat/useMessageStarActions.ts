import { useTranslation } from 'react-i18next'
import { setMessageStar, useMessageStarred, type StarMessage } from '@/lib/messages/messageStar'
import { safeFailureLine } from '@/session/renderer/features/sessions/gugu-reason'
import { useToast } from '../toastContext'

export function useMessageStarActions(message?: StarMessage) {
  const starred = useMessageStarred(message)
  const { toast } = useToast()
  const { t } = useTranslation('messaging')
  const onStar = message && ((on: boolean) => {
    void setMessageStar(message, on).catch(error => toast(t('message.actions.starFailed'), 'error', safeFailureLine(String(error.message ?? error))))
  })
  return { starred, onStar }
}
