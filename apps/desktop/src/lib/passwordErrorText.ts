import { i18n } from '@/i18n'
import '@/i18n/registerSettingsCatalog'

const ERROR_KEYS: Readonly<Record<string, string>> = {
  SYSTEM_STORAGE_UNAVAILABLE: 'systemStorage', CANNOT_UNLOCK: 'cannotUnlock', INVALID_INPUT: 'invalidInput',
  STALE_REFERENCE: 'stale', RECOVERY_INVALID: 'recoveryInvalid', REPLACED: 'replaced', SYNCING: 'syncing',
}
export const passwordErrorText = (code: string) => i18n.t(`passwords.errors.${ERROR_KEYS[code] ?? 'generic'}`, { ns: 'settings' })
