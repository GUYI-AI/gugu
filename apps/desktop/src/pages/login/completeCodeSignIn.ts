import type { AuthResult } from '../../lib/auth'
import { AccountKeptError } from '../../lib/accountKeptError'
import { sessionCoordinator } from '../../lib/sessionCoordinator'

/** Checks a sign-in code and takes the session it gives. Resolves to the failure, or nothing once signed in.
 *  `t` is the calling page's, on the `main` catalog. */
export async function completeCodeSignIn(t: (key: string) => string, verify: () => Promise<AuthResult>): Promise<AuthResult | undefined> {
  const attempt = sessionCoordinator.beginInteractiveLogin()
  const result = await verify()
  if (!result.success) return { ...result, error: result.error ?? t('auth.verifyFailed') }
  if (!result.session) return undefined
  try {
    await sessionCoordinator.acceptInteractiveSession(attempt, result.session)
  } catch (error) {
    // The coordinator already logs why the local save failed.
    return { success: false, error: error instanceof AccountKeptError ? error.message : t('auth.sessionStorageFailed') }
  }
}
