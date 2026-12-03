import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import '@/components/session-watch/session-flow-catalog'
import { Button } from '@/components/ui/Button'
import { useAuth } from '@/store/auth'
import { phoneSessionSendKey, readPhoneSessionSend, restorePhoneSessionDraft, retryPhoneSessionSend, subscribePhoneSessionSend, type PhoneSessionComposer, type StoredPhoneSessionSend } from './phoneSessionSend'

/** An unacknowledged request is never replayed just because this component mounted. */
export function PhoneSessionDraftRecovery({ deviceId, sessionId, composer, sending }: {
  deviceId: string
  sessionId: string
  composer: PhoneSessionComposer
  sending: boolean
}) {
  const { t } = useTranslation('mobileTaskFlow')
  const ownerId = useAuth().user?.id
  const key = ownerId ? phoneSessionSendKey(ownerId, deviceId, sessionId) : null
  const [saved, setSaved] = useState<{ key: string; pending: StoredPhoneSessionSend | null; error: string | null } | null>(null)
  const [retryState, setRetryState] = useState<{ key: string; busy: boolean; error: string | null } | null>(null)
  const currentKey = useRef(key)
  currentKey.current = key
  const restored = useRef<{ key: string; text: string } | null>(null)
  const pending = saved?.key === key ? saved.pending : null
  const error = saved?.key === key ? saved.error : null
  const retrying = retryState?.key === key && retryState.busy
  const retryError = retryState?.key === key ? retryState.error : null

  useEffect(() => () => {
    const injected = restored.current
    const current = composer.getState()
    if (injected?.key === key && current.text === injected.text && !current.attachments?.length) composer.setText('')
    if (currentKey.current === key) currentKey.current = null
  }, [key, composer])

  useEffect(() => {
    if (!ownerId || !key) return
    const refresh = () => {
      try { setSaved({ key, pending: readPhoneSessionSend(ownerId, deviceId, sessionId), error: null }) }
      catch { setSaved({ key, pending: null, error: t('draftRecovery.readFailed') }) }
    }
    refresh()
    const stop = subscribePhoneSessionSend((changed) => { if (changed === key) refresh() })
    const onStorage = (event: StorageEvent) => { if (event.key === key || event.key === null) refresh() }
    window.addEventListener('storage', onStorage)
    return () => { stop(); window.removeEventListener('storage', onStorage) }
  }, [ownerId, deviceId, sessionId, key, t])

  useEffect(() => {
    if (pending && key && !sending && !retrying && restorePhoneSessionDraft(composer, pending.text)) restored.current = { key, text: pending.text }
  }, [composer, pending, sending, retrying, key])

  const retry = async () => {
    if (!pending || !key || retrying || sending) return
    const startedFor = key
    setRetryState({ key, busy: true, error: null })
    try {
      await retryPhoneSessionSend(ownerId!, deviceId, sessionId, pending.id)
      if (currentKey.current !== startedFor) return
      const current = composer.getState()
      if (current.text === pending.text && !current.attachments?.length) composer.setText('')
    } catch (cause) {
      if (currentKey.current === startedFor) setRetryState({ key: startedFor, busy: false, error: cause instanceof Error ? cause.message : t('draftRecovery.retryFailed') })
    } finally {
      if (currentKey.current === startedFor) setRetryState((current) => current?.key === startedFor ? { ...current, busy: false } : current)
    }
  }

  if ((!pending && !error) || (sending && !retrying)) return null
  return (
    <div className="gg-aw-action-error" data-testid="phone-session-draft-recovery">
      {error ? <p role="alert">{error}</p> : (
        <>
          <p role="status">{t('draftRecovery.pending')}</p>
          <details>
            <summary>{t('draftRecovery.viewOriginal')}</summary>
            <div className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words" data-testid="phone-session-recovered-text">{pending!.text}</div>
          </details>
          <Button size="sm" disabled={sending || retrying} data-testid="phone-session-retry-original" onClick={() => void retry()}>{retrying ? t('draftRecovery.retrying') : t('draftRecovery.retryOriginal')}</Button>
          {retryError && <p role="alert">{retryError}</p>}
        </>
      )}
    </div>
  )
}
