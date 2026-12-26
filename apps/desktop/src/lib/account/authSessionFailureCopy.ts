import { PERMANENT_AUTH_CODES } from './authFailureCodes'
import { i18n } from '@/i18n/runtime'
import '@/i18n/registerMainCatalog'

/** Only login/session failures belong here; OTP, provider and transport errors
 * keep their existing meanings. Both login forms and general UI use this copy. */
export function authSessionFailureCopy(error: unknown): string | null {
  const detail = typeof error === 'object' && error !== null ? error as { code?: unknown; message?: unknown; name?: unknown } : {}
  const code = typeof detail.code === 'string' ? detail.code.toLowerCase() : ''
  const message = typeof detail.message === 'string' ? detail.message : typeof error === 'string' ? error : ''
  // Said by its code: the sign-in service's own words are English.
  if (code === 'user_banned') return i18n.t('auth.accountSuspended', { ns: 'main' })
  if ((PERMANENT_AUTH_CODES.has(code) && code !== 'user_not_found') || detail.name === 'AuthSessionMissingError' || ['jwt_expired', 'auth_expired'].includes(code)
    || /\bjwt\s+(?:has\s+)?expired\b|Committed access token has expired/i.test(message)) {
    return i18n.t('auth.sessionExpired', { ns: 'main' })
  }
  if (['bad_jwt', 'auth_check_failed', 'auth_identity_mismatch', 'auth_session_invalid', 'pgrst301', 'pgrst303'].includes(code)
    || /No suitable key or wrong key type|Cannot verify the current native login/i.test(message)) {
    return i18n.t('auth.sessionUnverified', { ns: 'main' })
  }
  if (['auth_storage_invalid', 'auth_retirement_failed'].includes(code)
    || /Cannot retire the previous native login|Session storage cleanup failed|Persisted auth session changed before cleanup/i.test(message)) {
    return i18n.t('auth.sessionStorageFailed', { ns: 'main' })
  }
  return null
}
