import { useTranslation } from 'react-i18next'
import { setMessageStar, useMessageStarred, type StarMessage } from '@/lib/messages/messageStar'
import { safeFailureLine } from '@/session/renderer/features/sessions/gugu-reason'
import { useToast } from '../toastContext'

/** Star or unstar a message; a failure is a toast, and the promise says whether the change went through. */
export function useSetMessageStar() {
  const { toast } = useToast()
  const { t } = useTranslation('messaging')
  return (message: StarMessage, on: boolean): Promise<boolean> => setMessageStar(message, on).then(() => true, error => {
    toast(t('message.actions.starFailed'), 'error', safeFailureLine(String(error.message ?? error)))
    return false
  })
}

export function useMessageStarActions(message?: StarMessage) {
  const starred = useMessageStarred(message)
  const setStar = useSetMessageStar()
  const onStar = message && ((on: boolean) => { void setStar(message, on) })
  return { starred, onStar }
}
