import { useState } from 'react'
import { replica, useReplica } from '@/lib/replica'
import { useTranslation } from 'react-i18next'
import { SettingsGroup, SettingsNote, SettingsRow } from '@/components/settings/SettingsPrimitives'
import { Button } from '@/components/ui/Button'
import { useDevicesStore } from '@/store/devicesContext'
import { nativeAgent, phoneAgentAvailable, type RecordingFolder, type RecordingSyncStatus } from '../local-agent/nativeAgent'
import { usePhoneDevice } from './phoneDeviceRuntime'

const recordingSyncStatus = replica({
  name: 'recordingSyncStatus',
  scope: 'account',
  networkMode: 'always',
  fresh: Infinity,
  refreshOnFocus: true,
  read: (ownerId: string) => nativeAgent.recordingSync({ ownerId, action: 'status' }),
})

export function RecordingSyncControl({ ownerId }: { ownerId: string }) {
  const { t } = useTranslation('settings', { keyPrefix: 'devices.phoneActions.recordingSync' })
  const { devices } = useDevicesStore()
  const { host } = usePhoneDevice()
  const available = phoneAgentAvailable()
  const reading = useReplica(recordingSyncStatus, available ? [] : null)
  const status: RecordingSyncStatus | undefined = reading.state === 'value' ? reading.value : undefined
  const [target, setTarget] = useState('')
  const [folder, setFolder] = useState<RecordingFolder>('Recordings')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  if (!available || status?.supported === false) return null
  const desktops = devices.filter(device => device.capabilities.host_kind === 'desktop')
  const ready = host?.ownerId === ownerId && host.ready
  const action = async (action: 'permission' | 'start' | 'stop') => {
    setBusy(true); setFailed(false)
    try { recordingSyncStatus.set([], await nativeAgent.recordingSync({ ownerId, action, target, folder })) }
    catch { setFailed(true) }
    finally { setBusy(false) }
  }

  return <SettingsGroup title={t('title')} note={t('description')}>
    {(failed || reading.state === 'error') && <SettingsNote tone="danger" role="alert">{t('failed')}</SettingsNote>}
    {status && <>
      {status.configured ? <SettingsRow title={t(status.enabled ? 'on' : 'paused')}
        description={desktops.find(device => device.device_id === status.target)?.label}
        control={<Button size="sm" disabled={busy} onClick={() => void action('stop')}>{t('stop')}</Button>} />
        : <>
          <SettingsRow title={t('chooseDesktop')} control={
            <select aria-label={t('chooseDesktop')} value={target} onChange={event => setTarget(event.target.value)} className="max-w-full rounded-md border border-[var(--border)] bg-[var(--bg)] p-2 text-[var(--fg)]">
              <option value="">{t('chooseDesktop')}</option>
              {desktops.map(device => <option key={device.device_id} value={device.device_id}>{device.label}</option>)}
            </select>} />
          <SettingsRow title={t('folder')} control={
            <select aria-label={t('folder')} value={folder} onChange={event => setFolder(event.target.value as RecordingFolder)} className="rounded-md border border-[var(--border)] bg-[var(--bg)] p-2 text-[var(--fg)]">
              <option value="Recordings">Recordings</option><option value="Call Recordings">Call Recordings</option>
            </select>} />
          {!status.notifications && <SettingsNote>{t('needNotifications')}</SettingsNote>}
          {!ready && <SettingsNote>{t('needHost')}</SettingsNote>}
          {!status.permission
            ? <Button size="sm" disabled={busy} onClick={() => void action('permission')}>{t('permission')}</Button>
            : <Button size="sm" disabled={busy || !status.notifications || !ready || !desktops.some(device => device.device_id === target)}
                onClick={() => void action('start')}>{t('start')}</Button>}
        </>}
    </>}
  </SettingsGroup>
}
