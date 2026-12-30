import { useTranslation } from 'react-i18next'
import { ReadFailed } from '@/components/ui/ReadFailed'
import { useCapabilityAnswer } from '@/lib/installationCapabilities'
import { replica, retryOf, useReplica } from '@/lib/replica'

const storage = replica({
  name: 'fileStorageRequired',
  scope: 'account',
  fresh: 0,
  read: async (owner: string, chat: string) => {
    const { chatDb } = await import('@/lib/supabase')
    const { data, error } = await chatDb.rpc('file_storage_required', { p_chat: chat, p_as: owner })
    if (error) throw new Error(error.message)
    if (typeof data !== 'boolean') throw new Error('Unexpected file storage policy')
    return data
  },
})

/** A disclosure for the current attachment draft. Publication rechecks the policy on the server. */
export function useFileStorageNotice(chat: string | undefined) {
  const { t } = useTranslation('messaging')
  const offered = useCapabilityAnswer('managed_host')
  const reading = useReplica(storage, offered && chat ? [chat] : null)
  if (!chat || offered === false) return null
  if (reading.state === 'error' || reading.state === 'value' && reading.error) {
    const message = t('composer.storageUnknown')
    return { hold: message, line: <ReadFailed kind="stale" message={message} onRetry={retryOf(reading)} /> }
  }
  const pending = reading.state !== 'value'
  if (!pending && !reading.value) return null
  const message = pending ? t('composer.storageChecking') : t('composer.storedForGroup')
  return {
    hold: pending ? message : undefined,
    line: <div role="status" className="px-3 py-1 text-[length:var(--font-caption)] text-[var(--text-secondary)]">{message}</div>,
  }
}
