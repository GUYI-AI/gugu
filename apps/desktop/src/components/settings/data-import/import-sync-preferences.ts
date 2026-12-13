import type { AppSettings } from '@shared/core/app-settings'
import { fetchAppSettingValue, setAppSettingsValueInCache, updateAppSettingsRequest } from '@renderer/features/settings/app-settings-client'
import { ENVIRONMENT_IMPORT_CATEGORIES } from '@shared/core/session-import/environment-import'

type OwnerImportSettings = AppSettings['dataImport']['owners'][string]
const EMPTY_IMPORT_SETTINGS: OwnerImportSettings = { automatic: false, sources: [], categories: [...ENVIRONMENT_IMPORT_CATEGORIES] }

export function importSettingsForOwner(stored: AppSettings['dataImport'], ownerId: string): OwnerImportSettings {
  return stored.owners[ownerId] ?? EMPTY_IMPORT_SETTINGS
}


let writes: Promise<void> = Promise.resolve()

export function updateImportSettings(ownerId: string, change: (before: OwnerImportSettings) => OwnerImportSettings): Promise<void> {
  const operation = writes.then(async () => {
    const before = await fetchAppSettingValue('dataImport')
    const after = { owners: {
      ...before.owners,
      [ownerId]: change(before.owners[ownerId] ?? EMPTY_IMPORT_SETTINGS),
    } }
    await updateAppSettingsRequest('dataImport', after)
    setAppSettingsValueInCache('dataImport', after)
  })
  writes = operation.catch(() => {})
  return operation
}
