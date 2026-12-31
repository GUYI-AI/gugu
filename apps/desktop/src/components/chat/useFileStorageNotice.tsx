import { useEffect, useState } from 'react'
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

/** How long a send waits for the disclosure. Offline the read never settles, so it is not waited out. */
const HOLD_MS = 2_000

function useWaitedOut(waiting: boolean, chat: string | undefined): boolean {
  const [out, setOut] = useState(false)
  useEffect(() => {
    if (!waiting) return
    const timer = setTimeout(() => setOut(true), HOLD_MS)
    return () => { clearTimeout(timer); setOut(false) }
  }, [waiting, chat])
  return waiting && out
}

/**
 * A disclosure for the current attachment draft in a group, not the gate: publication checks the policy on the server
 * again. So it holds a send for a moment at most, and an unread policy never keeps an attachment from being sent.
 */
export function useFileStorageNotice(chat: string | undefined) {
  const { t } = useTranslation('messaging')
  const offered = useCapabilityAnswer('managed_host')
  const asked = !!offered && !!chat
  const reading = useReplica(storage, asked ? [chat] : null)
  const pending = asked && reading.state === 'unknown'
  const waitedOut = useWaitedOut(pending, chat)
  if (!asked || waitedOut) return null
  if (reading.state === 'error') {
    return { hold: undefined, line: <ReadFailed kind="stale" message={t('composer.storageUnknown')} onRetry={retryOf(reading)} /> }
  }
  if (reading.state === 'value' && !reading.value) return null
  const message = pending ? t('composer.storageChecking') : t('composer.storedForGroup')
  return {
    hold: pending ? message : undefined,
    line: <div role="status" className="px-3 py-1 text-[length:var(--font-caption)] text-[var(--text-secondary)]">{message}</div>,
  }
}
