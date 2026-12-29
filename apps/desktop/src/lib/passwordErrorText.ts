import { i18n } from '@/i18n'
import '@/i18n/registerSettingsCatalog'

const ERROR_KEYS: Readonly<Record<string, string>> = {
  SYSTEM_STORAGE_UNAVAILABLE: 'errors.systemStorage', LOST: 'errors.systemStorage', CANNOT_UNLOCK: 'errors.cannotUnlock', INVALID_INPUT: 'errors.invalidInput',
  STALE_REFERENCE: 'errors.stale', RECOVERY_INVALID: 'errors.recoveryInvalid', REPLACED: 'errors.replaced', SYNCING: 'errors.syncing',
  DATA_MISSING: 'missing', DATA_MISSING_SYNCED: 'missingSynced', DATA_MISSING_UNOPENED: 'missingUnopened',
}
export const passwordErrorText = (code: string) => i18n.t(`passwords.${ERROR_KEYS[code] ?? 'errors.generic'}`, { ns: 'settings' })
