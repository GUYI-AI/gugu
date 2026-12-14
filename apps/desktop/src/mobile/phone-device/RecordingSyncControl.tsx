import { useEffect, useState } from 'react'
import { link } from '@/lib/connection/link'
import { replica, useReplica } from '@/lib/replica'
import { useTranslation } from 'react-i18next'
import { SettingsGroup, SettingsNote, SettingsRow } from '@/components/settings/SettingsPrimitives'
import { SettingsChoice } from '@/components/settings/SettingsChoice'
import { Button } from '@/components/ui/Button'
import { useDevicesStore } from '@/store/devicesContext'
import { nativeAgent, phoneAgentAvailable, type RecordingFolder, type RecordingSyncStatus } from '../local-agent/nativeAgent'
import { usePhoneDevice } from './phoneDeviceRuntime'

/** This phone's own recording sync, as its plugin says it: polled while it runs. Nothing tells when it changes outside the
 * app (a permission granted in the system settings), so it is read again each time the person comes back to the app. */
const recordingSyncStatus = replica({
  name: 'recordingSyncStatus',
  scope: 'account',
  networkMode: 'always',
  fresh: Infinity,
  refreshEvery: value => value?.configured ? 2_000 : false,
  read: (ownerId: string) => nativeAgent.recordingSync({ ownerId, action: 'status' }),
})

const failureLabels = {
  recording_directory_unavailable: 'directoryUnavailable',
  recording_pending_frame: 'pendingFrame',
} as const

function RecordingSyncFailure({ code }: { code?: string }) {
  const { t } = useTranslation('settings', { keyPrefix: 'devices.phoneActions.recordingSync' })
  if (!code) return null
  return <SettingsNote tone="danger" role="status">{t(failureLabels[code as keyof typeof failureLabels] ?? 'transferFailed')}</SettingsNote>
}

function selectedRecordingFolder(choice: RecordingFolder | undefined, status: RecordingSyncStatus | undefined) {
  return choice ?? status?.folder ?? 'Recordings'
}

function recordingSyncPrerequisite(ready: boolean, notifications: boolean) {
  if (!ready) return 'needHost'
  return notifications ? null : 'needNotifications'
}

export function RecordingSyncControl({ ownerId }: { ownerId: string }) {
  const { t } = useTranslation('settings', { keyPrefix: 'devices.phoneActions.recordingSync' })
  const { devices } = useDevicesStore()
  const { host } = usePhoneDevice()
  const available = phoneAgentAvailable()
  useEffect(() => available ? link.onReturn(() => { void recordingSyncStatus.refresh() }) : undefined, [available])
  const reading = useReplica(recordingSyncStatus, available ? [] : null)
  const status: RecordingSyncStatus | undefined = reading.state === 'value' ? reading.value : undefined
  const [target, setTarget] = useState('')
  const [folderChoice, setFolder] = useState<RecordingFolder>()
  const folder = selectedRecordingFolder(folderChoice, status)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  if (!available || !status?.supported) return null
  const desktops = devices.filter(device => device.capabilities.host_kind === 'desktop')
  const ready = host?.ownerId === ownerId && host.ready
  const prerequisite = recordingSyncPrerequisite(ready, status.notifications)
  const authorized = status?.permission && status.folder === folder
  const action = async (action: 'permission' | 'start' | 'stop') => {
    setBusy(true); setFailed(false)
    try { recordingSyncStatus.set([], await nativeAgent.recordingSync({ ownerId, action, target, folder })) }
    catch { setFailed(true) }
    finally { setBusy(false) }
  }

  return <SettingsGroup className="gg-phone-recording-sync" title={t('title')} note={t('description')}>
    {(failed || reading.state === 'error') && <SettingsNote tone="danger" role="alert">{t('failed')}</SettingsNote>}
    {status && <>
      <RecordingSyncFailure code={status.failure} />
      {status.configured ? <SettingsRow title={t(status.enabled && ready ? 'on' : 'paused')}
        description={desktops.find(device => device.device_id === status.target)?.label}
        control={<Button size="sm" disabled={busy} onClick={() => void action('stop')}>{t('stop')}</Button>} />
        : <>
          {prerequisite && <SettingsNote className="gg-phone-recording-prerequisite">{t(prerequisite)}</SettingsNote>}
          <SettingsRow className="gg-phone-recording-choice" data-current-target={Boolean(target)} title={t('chooseDesktop')} control={
            <SettingsChoice id="phone-recording-desktop" label={t('chooseDesktop')} mobile value={target} onChange={setTarget}
              options={[{ value: '', label: t('chooseDesktop') }, ...desktops.map(device => ({ value: device.device_id, label: device.label }))]} />} />
          <SettingsRow className="gg-phone-recording-choice" title={t('folder')} control={
            <SettingsChoice<RecordingFolder> id="phone-recording-folder" label={t('folder')} mobile value={folder} onChange={setFolder}
              options={[{ value: 'Recordings', label: 'Recordings' }, { value: 'Call Recordings', label: 'Call Recordings' }]} />} />
          {!authorized
            ? <Button className="gg-phone-device-action" variant="ghost" size="sm" disabled={busy} onClick={() => void action('permission')}>{t('permission')}</Button>
            : <Button size="sm" disabled={busy || !status.notifications || !ready || !desktops.some(device => device.device_id === target)}
                onClick={() => void action('start')}>{t('start')}</Button>}
        </>}
    </>}
  </SettingsGroup>
}
