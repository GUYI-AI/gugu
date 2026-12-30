export const MAIN_AUTH_STORAGE_KEY = 'sb-main'
export const MAIN_PKCE_STORAGE_KEY = `${MAIN_AUTH_STORAGE_KEY}-code-verifier`
export const OAUTH_PENDING_STORAGE_KEY = `${MAIN_AUTH_STORAGE_KEY}-oauth-pending`

/** The phone's kept sign-in of one account (@@@phone-sign-ins); the native stores admit exactly this form. */
export const phoneSignInStorageKey = (accountId: string): string => `sb-signin-${accountId}`

export function isAuthTemporaryStorageKey(key: string): boolean {
  return key === MAIN_PKCE_STORAGE_KEY || key === OAUTH_PENDING_STORAGE_KEY
}
