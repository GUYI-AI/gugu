import { useState } from 'react'
import { refreshFailure, useReplica } from '../../lib/replica'
import { Unknown } from '../ui/Unknown'
import { useTranslation } from 'react-i18next'
import { FILE_RETENTIONS, TEMPORARY_RETENTIONS, deviceUploads, parseFileStorage, type FileStorage } from '@gugu/core/shared/fileStorage'
import { messageForUser } from '@/lib/userFacingError'
import { writeDeviceUpload, writeFileStorage } from '../../lib/fileStorage'
import { ownSettings } from '../../lib/ownSettings'
import { devicesModel } from '../../store/devicesCache'
import { useAuth } from '../../store/auth'
import { Button } from '../ui/Button'
import { useSettingsDetail } from './SettingsDetailNavigation'
import { FileStorageDashboard } from './FileStorageDashboard'
import { SettingsGroup, SettingsNote, SettingsPage, SettingsRow } from './SettingsPrimitives'
import { RefreshFailed } from '../ui/RefreshFailed'
import { useMobileShell } from '@/hooks/useMobileShell'
import { SettingsChoice } from './SettingsChoice'

function useFileStorageView(userId: string | undefined) {
  const row = useReplica(ownSettings, userId ? ['user'] : null)
  const devices = useReplica(devicesModel, userId ? [] : null)
  const current = devices.state === 'value' ? devices.value.find((device) => device.is_current_device) ?? null : undefined
  const state = row.state === 'value' && current !== undefined ? { config: row.value, storage: parseFileStorage(row.value), current } : null
  const failure = row.state === 'error' ? row.error : devices.state === 'error' ? devices.error : null
  const loadFailed = failure ? messageForUser(failure) : ''
  return { row, devices, state, loadFailed }
}

/**
 * 「文件存储与读取」(owner 10-27):上面是仪表盘(FileStorageDashboard,只算自己上传的),下面一组设置。
 * 「从这台设备发的文件」(owner 11-28,D4):每台设备一份,这里改的是这台设备的;别的设备的在「设置 → 设备」里各自那一行
 * (DeviceFileUploadControl)。留在设备上时,有人打开才临时传一份到云端,那份留多久跟着下一行。
 * 「标了临时的文件」留多久(temporary_retention):人人都有。
 */
export function FileStorageSection({ onBack }: { onBack: () => void }) {
  const { t } = useTranslation('settings')
  const mobile = useMobileShell()
  useSettingsDetail('file-storage', t('fileStorage.title'), onBack)
  const { user } = useAuth()
  const userId = user?.id
  const { row, devices, state, loadFailed } = useFileStorageView(userId)
  const [saveFailed, setSaveFailed] = useState('')
  const load = () => { void ownSettings.refresh('user'); void devicesModel.refresh() }

  // A save puts the row the server kept into ownSettings: every reader of that row (this page among them) sees it.
  const saving = (write: Promise<unknown>) => { setSaveFailed(''); write.catch((cause: unknown) => { setSaveFailed(messageForUser(cause)); load() }) }
  const update = (change: Partial<FileStorage>) => { if (userId) saving(writeFileStorage(userId, change)) }

  if (loadFailed) {
    return <SettingsPage><SettingsGroup title={t('fileStorage.settingsTitle')}>
      <SettingsRow description={loadFailed} control={<Button variant="secondary" size="sm" onClick={load}>{t('fileStorage.retry')}</Button>} />
    </SettingsGroup></SettingsPage>
  }
  if (!state) return <SettingsPage><FileStorageDashboard /><SettingsGroup title={t('fileStorage.settingsTitle')}>
    <SettingsRow title={t('fileStorage.kept')} description={t('fileStorage.keptHint')} control={<Unknown className="h-[var(--control-h-md)] w-28" />} />
  </SettingsGroup></SettingsPage>

  const { storage, current: here } = state
  const uploads = here ? deviceUploads(state.config, here.device_id, here.capabilities.connect_via) : true
  return (
    <SettingsPage data-testid="settings-file-storage">
      <FileStorageDashboard />
      <SettingsGroup title={t('fileStorage.settingsTitle')}
        footer={<>
          {saveFailed && <SettingsNote tone="danger">{saveFailed}</SettingsNote>}
          <RefreshFailed error={refreshFailure(row) ?? refreshFailure(devices)} onRetry={load} />
        </>}>
        {here && <DeviceFileUploadControl id="settings-file-mode" uploads={uploads} mobile={mobile}
          onChange={upload => userId && saving(writeDeviceUpload(userId, here.device_id, upload))} />}
        {!uploads && <SettingsRow title={<label htmlFor="settings-file-retention">{t('fileStorage.temporaryRetention')}</label>}
          description={t('fileStorage.temporaryRetentionHint')}
          control={<SettingsChoice id="settings-file-retention" label={t('fileStorage.temporaryRetention')} mobile={mobile} value={storage.retention}
            options={FILE_RETENTIONS.map(value => ({ value, label: t(`fileStorage.retentions.${value}`) }))}
            onChange={retention => update({ retention })} />} />}
        <SettingsRow title={<label htmlFor="settings-kept-retention">{t('fileStorage.kept')}</label>} description={t('fileStorage.keptHint')}
          control={<SettingsChoice id="settings-kept-retention" label={t('fileStorage.kept')} mobile={mobile} value={storage.temporary_retention}
            options={TEMPORARY_RETENTIONS.map(value => ({ value, label: t(`fileStorage.retentions.${value}`) }))}
            onChange={temporary_retention => update({ temporary_retention })} />} />
      </SettingsGroup>
    </SettingsPage>
  )
}

/** The one row of a device's own choice for the files sent from it: here for this device, in its detail for another. */
export function DeviceFileUploadControl({ id, name, uploads, mobile, onChange }: {
  id: string; name?: string; uploads: boolean; mobile: boolean; onChange: (upload: boolean) => void
}) {
  const { t } = useTranslation('settings')
  const title = name ? t('fileStorage.filesFrom', { name }) : t('fileStorage.files')
  return <SettingsRow title={<label htmlFor={id}>{title}</label>}
    description={t(uploads ? 'fileStorage.filesCloudHint' : 'fileStorage.filesMachineHint')}
    control={<SettingsChoice id={id} label={title} mobile={mobile} value={uploads ? 'cloud' : 'machine'}
      options={[
        { value: 'machine', label: t('fileStorage.filesMachine') },
        { value: 'cloud', label: t('fileStorage.filesCloud') },
      ]}
      onChange={value => onChange(value === 'cloud')} />} />
}
