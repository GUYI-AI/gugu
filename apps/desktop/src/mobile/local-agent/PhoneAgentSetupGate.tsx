import '@/i18n/registerSettingsCatalog'
import { rendererLogger } from '@/lib/log';
import { messageForUser } from '@/lib/userFacingError';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject, type Dispatch, type SetStateAction } from 'react'
import { Button } from '@/components/ui/Button'
import { Sheet } from '@/components/ui/Sheet'
import { SettingsNote, SettingsPage } from '@/components/settings/SettingsPrimitives'
import { platform } from '@/platform'
import { phoneInstallation } from '../phone-device/phoneInstallation'
import { useReplica } from '@/lib/replica'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { usePhoneHostIdentity } from './usePhoneHostIdentity'
import { retryPhoneHostPublication } from './phoneHostPublication'
import { PhoneAgentSetup } from './PhoneAgentSetup'
import { PhoneInstallationContext } from './PhoneInstallationContext'
import { phoneAgentSetupRequest, readPhoneAgentSetup, savePhoneAgentSetup, subscribePhoneAgentSetup, type PhoneAgentSetupProgress } from './PhoneAgentSetupState'

type StoredPhoneSetup = { ownerId: string; request: number; installId: string; progress: PhoneAgentSetupProgress }

/** Keep the app roots mounted: enabling a host in the guide must start the real native lifecycle. */
export function PhoneAgentSetupGate({ ownerId, children }: { ownerId: string; children: ReactNode }) {
  const { t } = useTranslation('settings')
  const identity = usePhoneHostIdentity(ownerId)
  const binding = identity.binding
  const iosInstallationId = binding?.installationId ?? null
  const [setup, setSetup] = useState<StoredPhoneSetup | null>(null)
  const [visible, setVisible] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  const requested = useSyncExternalStore(subscribePhoneAgentSetup, () => phoneAgentSetupRequest(ownerId), () => 0)
  const handled = useRef(new Map<string, number>())
  const dismissedBeforeIdentity = useRef<string | null>(null)
  const currentSetup = activePhoneSetup(setup, ownerId, retry, identity.ios, iosInstallationId)

  const { phoneHost, installId, installFailure } = usePhoneSetupInstallation(identity.ios, iosInstallationId)
  useHydratePhoneSetup({ ownerId, retry, phoneHost, installId, installFailure, ios: identity.ios,
    dismissedBeforeIdentity, setSetup, setError, setVisible })

  useShowRequestedPhoneSetup({ ownerId, requested, currentSetup, ios: identity.ios, binding,
    handled, setVisible, setError, setRetry })

  const save = (progress: PhoneAgentSetupProgress) => saveCurrentPhoneSetup(ownerId, currentSetup, progress, setSetup, setError)
  const dismiss = () => {
    handled.current.set(ownerId, requested)
    if (currentSetup) save({ ...currentSetup.progress, dismissed: true })
    else dismissedBeforeIdentity.current = ownerId
    setVisible(false)
  }

  return (
    <PhoneInstallationContext.Provider value={currentSetup ? ownerId : null}>
      {children}
      {platform.capabilities?.phoneAgentHost && visible && (
        <Sheet onClose={dismiss} ariaLabel={t('devices.phoneActions.setupTitle')} titleId="phone-agent-setup-heading" fullScreenMobile testId="phone-agent-setup">
          {currentSetup ? (
            <PhoneAgentSetup
              key={`${ownerId}:${currentSetup.installId}`}
              ownerId={ownerId}
              onFinish={() => { if (save({ step: 'tools', dismissed: true, completed: true })) setVisible(false) }}
              onLater={dismiss}
              saveError={error}
            />
          ) : renderPhoneSetupUnavailable({ identity, binding, error, setError, setRetry, dismiss, t })}
        </Sheet>
      )}
    </PhoneInstallationContext.Provider>
  )
}

function usePhoneSetupInstallation(ios: boolean, iosInstallationId: string | null) {
  // Progress is read against the installation (native), never a restored WebView identifier.
  const phoneHost = platform.kind === 'capacitor' && !!(platform.capabilities?.phoneDevice || platform.capabilities?.phoneAgentHost)
  const installation = useReplica(phoneInstallation, phoneHost && !ios ? [] : null)
  const installId = !phoneHost ? null : ios ? iosInstallationId : installation.state === 'value' ? installation.value.installId : null
  const installFailure = phoneHost && !ios && installation.state === 'error' ? installation.error : null
  return { phoneHost, installId, installFailure }
}

function activePhoneSetup(
  setup: StoredPhoneSetup | null, ownerId: string, retry: number, ios: boolean, iosInstallationId: string | null,
) {
  return setup?.ownerId === ownerId && setup.request === retry && (!ios || setup.installId === iosInstallationId) ? setup : null
}

function useHydratePhoneSetup({
  ownerId, retry, phoneHost, installId, installFailure, ios, dismissedBeforeIdentity, setSetup, setError, setVisible,
}: {
  ownerId: string
  retry: number
  phoneHost: boolean
  installId: string | null
  installFailure: unknown
  ios: boolean
  dismissedBeforeIdentity: RefObject<string | null>
  setSetup: (setup: StoredPhoneSetup | null) => void
  setError: (error: string | null) => void
  setVisible: (visible: boolean) => void
}) {
  useEffect(() => {
    if (!phoneHost) return
    setError(null)
    setVisible(false)
    if (!installId) { setSetup(null); return }
    try {
      let progress = readPhoneAgentSetup(ownerId, installId)
      if (dismissedBeforeIdentity.current === ownerId) {
        progress = { ...progress, dismissed: true }
        savePhoneAgentSetup(ownerId, installId, progress)
        dismissedBeforeIdentity.current = null
      }
      setSetup({ ownerId, request: retry, installId, progress })
      setVisible(!progress.dismissed && !progress.completed)
    } catch (error) {
      rendererLogger('actions/PhoneAgentSetupGate').error({ error: error }, 'action failed')
      // Corrupt presentation progress never authorizes tools. Let a deliberate next/finish save it again.
      setSetup({ ownerId, request: retry, installId, progress: { step: 'host', dismissed: false, completed: false } })
      setError(messageForUser(error))
      setVisible(true)
    }
  }, [ownerId, retry, phoneHost, installId, dismissedBeforeIdentity, setSetup, setError, setVisible])
  useEffect(() => {
    if (!installFailure) return
    rendererLogger('actions/PhoneAgentSetupGate').error({ error: installFailure }, 'action failed')
    setError(messageForUser(installFailure))
    setVisible(true)
  }, [installFailure, setError, setVisible])
  useEffect(() => { if (retry > 0 && phoneHost && !ios) void phoneInstallation.refresh() }, [retry, phoneHost, ios])
}

function useShowRequestedPhoneSetup({
  ownerId, requested, currentSetup, ios, binding, handled, setVisible, setError, setRetry,
}: {
  ownerId: string
  requested: number
  currentSetup: StoredPhoneSetup | null
  ios: boolean
  binding: ReturnType<typeof usePhoneHostIdentity>['binding']
  handled: RefObject<Map<string, number>>
  setVisible: (visible: boolean) => void
  setError: (error: string | null) => void
  setRetry: Dispatch<SetStateAction<number>>
}) {
  useEffect(() => {
    if (!requested || requested <= (handled.current.get(ownerId) ?? 0)) return
    if (ios && !binding) { setVisible(true); return }
    setError(null)
    if (currentSetup) {
      handled.current.set(ownerId, requested)
      setVisible(true)
    } else setRetry((value) => value + 1)
  }, [ownerId, requested, currentSetup, ios, binding, handled, setVisible, setError, setRetry])
}

function saveCurrentPhoneSetup(
  ownerId: string,
  currentSetup: StoredPhoneSetup | null,
  progress: PhoneAgentSetupProgress,
  setSetup: (setup: StoredPhoneSetup | null) => void,
  setError: (error: string | null) => void,
) {
  if (!currentSetup) return false
  try {
    savePhoneAgentSetup(ownerId, currentSetup.installId, progress)
    setSetup({ ...currentSetup, progress })
    setError(null)
    return true
  } catch (error) {
    rendererLogger('actions/PhoneAgentSetupGate').error({ error: error }, 'action failed')
    setError(messageForUser(error))
    return false
  }
}

function renderPhoneSetupUnavailable({
  identity, binding, error, setError, setRetry, dismiss, t,
}: {
  identity: ReturnType<typeof usePhoneHostIdentity>
  binding: ReturnType<typeof usePhoneHostIdentity>['binding']
  error: string | null
  setError: (error: string | null) => void
  setRetry: Dispatch<SetStateAction<number>>
  dismiss: () => void
  t: TFunction<'settings'>
}) {
  return (
    <SettingsPage className="gg-phone-setup gg-phone-setup-unavailable">
      <h2 id="phone-agent-setup-heading" className="gg-phone-setup-heading">{t('devices.phoneActions.setupUnavailable')}</h2>
      <SettingsNote role="alert">{error ?? t(identity.publication.status === 'failed' || identity.publication.status === 'unavailable'
        ? 'devices.phoneActions.host.operationFailed' : 'devices.phoneActions.host.waiting')}</SettingsNote>
      <div className="flex gap-2">
        <Button onClick={() => {
          if (identity.ios && !binding) void retryPhoneHostPublication().catch(cause => {
            rendererLogger('actions/PhoneAgentSetupGate').error({ error: cause }, 'action failed')
            setError(t('devices.phoneActions.host.operationFailed'))
          })
          setRetry((value) => value + 1)
        }}>{t('devices.retry')}</Button>
        <Button variant="ghost" onClick={dismiss}>{t('devices.phoneActions.setupLater')}</Button>
      </div>
    </SettingsPage>
  )
}
