import '@/i18n/registerSettingsCatalog'
import { rendererLogger } from '@/lib/log'
import { messageForUser } from '@/lib/userFacingError'
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Button } from '@/components/ui/Button'
import { Sheet } from '@/components/ui/Sheet'
import { SettingsNote, SettingsPage } from '@/components/settings/SettingsPrimitives'
import { platform } from '@/platform'
import { phoneInstallation } from '../phone-device/phoneInstallation'
import { openPhonePermissions } from '../phone-device/phonePermissionsNavigation'
import { useReplica } from '@/lib/replica'
import { useTranslation } from 'react-i18next'
import { usePhoneHostIdentity } from './usePhoneHostIdentity'
import { retryPhoneHostPublication } from './phoneHostPublication'
import { PhoneAgentSetup } from './PhoneAgentSetup'
import { PhoneInstallationContext } from './PhoneInstallationContext'
import { phoneAgentSetupRequest, readPhoneAgentSetup, savePhoneAgentSetup, subscribePhoneAgentSetup, type PhoneAgentSetupProgress } from './PhoneAgentSetupState'

type StoredPhoneSetup = { ownerId: string; request: number; installId: string; progress: PhoneAgentSetupProgress }

/** Keep the app roots mounted: enabling a host in the guide must start the real native lifecycle. */
export function PhoneAgentSetupGate({ ownerId, children }: { ownerId: string; children: ReactNode }) {
  const { t } = useTranslation('settings')
  const { ios, binding, publication } = usePhoneHostIdentity(ownerId)
  const [setup, setSetup] = useState<StoredPhoneSetup | null>(null)
  const [visible, setVisible] = useState(false)
  // The full-screen guide would cover My → Permissions: it steps aside until the person backs out of that page.
  const [atPermissions, setAtPermissions] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  const requested = useSyncExternalStore(subscribePhoneAgentSetup, () => phoneAgentSetupRequest(ownerId), () => 0)
  const handled = useRef(new Map<string, number>())
  const dismissedBeforeIdentity = useRef<string | null>(null)
  const currentSetup = setup?.ownerId === ownerId && setup.request === retry && (!ios || setup.installId === binding?.installationId) ? setup : null
  const phoneHost = platform.kind === 'capacitor' && (platform.capabilities.phoneDevice || platform.capabilities.phoneAgentHost)
  const readsInstallation = phoneHost && !ios
  const installation = useReplica(phoneInstallation, readsInstallation ? [] : null)
  // Native installation owns setup progress. A restored WebView identifier is not installation proof.
  const installId = !phoneHost ? null : ios ? binding?.installationId ?? null : installation.state === 'value' ? installation.value.installId : null
  const installFailure = readsInstallation && installation.state === 'error' ? installation.error : null

  useEffect(() => {
    if (!phoneHost) return
    setError(null)
    setVisible(false)
    if (!installId) { setSetup(null); return }
    let progress: PhoneAgentSetupProgress
    try {
      progress = readPhoneAgentSetup(ownerId, installId)
      if (dismissedBeforeIdentity.current === ownerId) {
        progress = { ...progress, dismissed: true }
        savePhoneAgentSetup(ownerId, installId, progress)
        dismissedBeforeIdentity.current = null
      }
    } catch (error) {
      rendererLogger('actions/PhoneAgentSetupGate').error({ error: error }, 'action failed')
      // Corrupt progress starts the guide at the host step without authorizing tools.
      progress = { step: 'host', dismissed: false, completed: false }
      setError(messageForUser(error))
    }
    setSetup({ ownerId, request: retry, installId, progress })
    setVisible(!progress.dismissed && !progress.completed)
  }, [ownerId, retry, phoneHost, installId])
  useEffect(() => {
    if (!installFailure) return
    rendererLogger('actions/PhoneAgentSetupGate').error({ error: installFailure }, 'action failed')
    setError(messageForUser(installFailure))
    setVisible(true)
  }, [installFailure])
  useEffect(() => { if (retry > 0 && readsInstallation) void phoneInstallation.refresh() }, [retry, readsInstallation])
  useEffect(() => {
    if (requested <= (handled.current.get(ownerId) ?? 0)) return
    setAtPermissions(false)
    if (ios && !binding) { setVisible(true); return }
    setError(null)
    if (currentSetup) {
      handled.current.set(ownerId, requested)
      setVisible(true)
    } else setRetry((value) => value + 1)
  }, [ownerId, requested, currentSetup, ios, binding])

  function save(active: StoredPhoneSetup, progress: PhoneAgentSetupProgress) {
    try {
      savePhoneAgentSetup(ownerId, active.installId, progress)
      setSetup({ ...active, progress })
      setError(null)
      return true
    } catch (error) {
      rendererLogger('actions/PhoneAgentSetupGate').error({ error: error }, 'action failed')
      setError(messageForUser(error))
      return false
    }
  }

  const dismiss = () => {
    handled.current.set(ownerId, requested)
    if (currentSetup) save(currentSetup, { ...currentSetup.progress, dismissed: true })
    else dismissedBeforeIdentity.current = ownerId
    setVisible(false)
  }

  return <PhoneInstallationContext.Provider value={currentSetup ? ownerId : null}>
    {children}
    {platform.capabilities.phoneAgentHost && visible && !atPermissions && (
      <Sheet onClose={dismiss} ariaLabel={t('devices.phoneActions.setupTitle')} titleId="phone-agent-setup-heading" fullScreenMobile testId="phone-agent-setup">
        {currentSetup ? (
          <PhoneAgentSetup
            key={`${ownerId}:${currentSetup.installId}`}
            ownerId={ownerId}
            onFinish={() => { if (save(currentSetup, { step: 'tools', dismissed: true, completed: true })) setVisible(false) }}
            onLater={dismiss}
            onOpenPermissions={() => { setAtPermissions(true); openPhonePermissions(() => setAtPermissions(false)) }}
            saveError={error}
          />
        ) : renderUnavailable()}
      </Sheet>
    )}
  </PhoneInstallationContext.Provider>

  function renderUnavailable() {
    return <SettingsPage className="gg-phone-setup gg-phone-setup-unavailable">
      <h2 id="phone-agent-setup-heading" className="gg-phone-setup-heading">{t('devices.phoneActions.setupUnavailable')}</h2>
      <SettingsNote role="alert">{error ?? t(publication.status === 'failed' || publication.status === 'unavailable'
        ? 'devices.phoneActions.host.operationFailed' : 'devices.phoneActions.host.waiting')}</SettingsNote>
      <div className="flex gap-2">
        <Button onClick={() => {
          if (ios && !binding) void retryPhoneHostPublication().catch(cause => {
            rendererLogger('actions/PhoneAgentSetupGate').error({ error: cause }, 'action failed')
            setError(t('devices.phoneActions.host.operationFailed'))
          })
          setRetry((value) => value + 1)
        }}>{t('devices.retry')}</Button>
        <Button variant="ghost" onClick={dismiss}>{t('devices.phoneActions.setupLater')}</Button>
      </div>
    </SettingsPage>
  }
}
