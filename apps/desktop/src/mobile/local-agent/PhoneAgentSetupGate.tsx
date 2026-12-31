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
import { usePhoneAgentRetirement } from '@/lib/devices/phoneAgentsOffered'
import { usePhoneHostIdentity } from './usePhoneHostIdentity'
import { retryPhoneHostPublication } from './phoneHostPublication'
import { PhoneAgentSetup } from './PhoneAgentSetup'
import { PhoneNotificationSetup } from './PhoneNotificationSetup'
import { finishNotificationSetup, firstNotificationRows, notificationSetupDone, type NotificationRows } from './notificationStep'
import { usePhoneMaker } from './usePhoneMaker'
import { holdAlertPermissionAsk } from '@/lib/devices/systemPermissions'
import { useDevicePreferences } from '@/lib/devices/devicePreferences'
import { PhoneInstallationContext } from './PhoneInstallationContext'
import { phoneAgentSetupRequest, readPhoneAgentSetup, savePhoneAgentSetup, subscribePhoneAgentSetup, type PhoneAgentSetupProgress } from './PhoneAgentSetupState'

type StoredPhoneSetup = { ownerId: string; request: number; installId: string; progress: PhoneAgentSetupProgress }

/** Keep the app roots mounted: enabling a host in the guide must start the real native lifecycle. */
export function PhoneAgentSetupGate({ ownerId, children }: { ownerId: string; children: ReactNode }) {
  const { t } = useTranslation('settings')
  const { ios, binding, publication } = usePhoneHostIdentity(ownerId)
  const [setup, setSetup] = useState<StoredPhoneSetup | null>(null)
  // 'permissions': the full-screen guide would cover My → Permissions, so it steps aside until the person backs out of that page.
  const [view, setView] = useState<'shown' | 'hidden' | 'permissions'>('hidden')
  const [error, setError] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  const requested = useSyncExternalStore(subscribePhoneAgentSetup, () => phoneAgentSetupRequest(ownerId), () => 0)
  const handled = useRef(new Map<string, number>())
  const dismissedBeforeIdentity = useRef<string | null>(null)
  const currentSetup = setup?.ownerId === ownerId && setup.request === retry && (!ios || setup.installId === binding?.installationId) ? setup : null
  const phoneHost = platform.kind === 'capacitor' && (platform.capabilities.phoneDevice || platform.capabilities.phoneAgentHost)
  const { installId, updated, installFailure } = useInstallationId(phoneHost || phoneAsksNotifications(), ios, binding?.installationId, retry)
  const notify = useNotificationPage(installId, updated, !!installFailure)
  // A retiring installation guides nobody to a phone agent; the notification page is the phone's own and stays.
  const retiring = !!usePhoneAgentRetirement()

  useEffect(() => {
    if (!phoneHost) return
    setError(null)
    setView('hidden')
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
    setView(progress.dismissed || progress.completed ? 'hidden' : 'shown')
  }, [ownerId, retry, phoneHost, installId])
  useEffect(() => {
    if (!installFailure) return
    rendererLogger('actions/PhoneAgentSetupGate').error({ error: installFailure }, 'action failed')
    setError(messageForUser(installFailure))
    setView('shown')
  }, [installFailure])
  useEffect(() => {
    if (requested <= (handled.current.get(ownerId) ?? 0)) return
    if (ios && !binding) { setView('shown'); return }
    setError(null)
    if (currentSetup) {
      handled.current.set(ownerId, requested)
      setView('shown')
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
    setView('hidden')
  }

  // Notifications first, then the agent guide, in one layer.
  const setupShown = !retiring && !notify.pending && !notify.page && platform.capabilities.phoneAgentHost && view === 'shown'
  return <PhoneInstallationContext.Provider value={currentSetup ? ownerId : null}>
    {children}
    {(notify.page || setupShown) && (
      <Sheet onClose={notify.page ? notify.finish : dismiss} ariaLabel={t(notify.page ? 'devices.phoneActions.notify.askTitle' : 'devices.phoneActions.setupTitle')} titleId="phone-agent-setup-heading" fullScreenMobile focusFrame={!!notify.page} testId="phone-agent-setup">
        {renderPage()}
      </Sheet>
    )}
  </PhoneInstallationContext.Provider>

  function renderPage() {
    if (notify.page) return <PhoneNotificationSetup start={notify.page.rows} maker={notify.page.maker} onDone={notify.finish} />
    if (!currentSetup) return renderUnavailable()
    return <PhoneAgentSetup
      key={`${ownerId}:${currentSetup.installId}`}
      ownerId={ownerId}
      onFinish={() => { if (save(currentSetup, { step: 'tools', dismissed: true, completed: true })) setView('hidden') }}
      onLater={dismiss}
      onOpenPermissions={() => { setView('permissions'); openPhonePermissions(() => setView('shown')) }}
      saveError={error}
    />
  }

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

const phoneAsksNotifications = (): boolean => platform.kind === 'capacitor' && platform.systemPermissions.includes('notifications')

/** Native installation owns setup progress. A restored WebView identifier is not installation proof. */
function useInstallationId(needed: boolean, ios: boolean, hostInstallation: string | undefined, retry: number) {
  const reads = needed && !ios
  const installation = useReplica(phoneInstallation, reads ? [] : null)
  useEffect(() => { if (retry > 0 && reads) void phoneInstallation.refresh() }, [retry, reads])
  return {
    installId: !needed ? null : ios ? hostInstallation ?? null : installation.state === 'value' ? installation.value.installId : null,
    // Android records it; an iPhone has no row it cannot read, so there it would change nothing.
    updated: reads && installation.state === 'value' && !!installation.value.info.updated_install,
    installFailure: reads && installation.state === 'error' ? installation.error : null,
  }
}

/** The first-run notification page of this installation: once per installation, whoever signs in, as permissions belong to the
 * phone. `pending`: not decided yet; `page`: what to show. It holds the chat's permission box. */
function useNotificationPage(installation: string | null, updated: boolean, unreadable: boolean) {
  const installId = phoneAsksNotifications() ? installation : null
  const maker = usePhoneMaker()
  const { chatMessages, chatSound } = useDevicePreferences(), silent = !chatSound
  const [decided, setDecided] = useState<{ installId: string; rows: NotificationRows | null } | null>(null)
  // Already gone through on this installation: known in the same render, so the usual start waits for nothing.
  const done = !!installId && notificationSetupDone(installId)
  useEffect(() => {
    if (!installId || !maker || done) return
    let current = true
    const decide = async () => {
      // Chat notifications switched off in Gugu: nothing on this phone is missing for them.
      const rows = chatMessages ? await firstNotificationRows(silent, maker, updated) : null
      if (!current) return
      if (!rows) finishNotificationSetup(installId)
      setDecided({ installId, rows })
    }
    void decide().catch(error => {
      rendererLogger('actions/PhoneAgentSetupGate').error({ error: error }, 'cannot read what notifications still need')
      if (current) setDecided({ installId, rows: null })
    })
    return () => { current = false }
  }, [installId, maker, done]) // eslint-disable-line react-hooks/exhaustive-deps
  const rows = done ? null : decided && decided.installId === installId ? decided.rows : undefined
  // For as long as this phone has the page, the system's box is asked from it alone, not again by the first chat opened.
  const held = phoneAsksNotifications() && !unreadable
  useEffect(() => { holdAlertPermissionAsk(held) }, [held])
  const finish = () => {
    if (!installId) return
    // Closed first: web storage that cannot be written must not keep the page open.
    setDecided({ installId, rows: null })
    finishNotificationSetup(installId)
  }
  return { pending: !!installId && rows === undefined, page: rows && maker ? { rows, maker } : null, finish }
}
