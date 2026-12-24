import type { AuthResult } from '../../lib/auth'
import { sessionCoordinator } from '../../lib/sessionCoordinator'

/** Checks a sign-in code and takes the session it gives. Resolves to the failure, or nothing once signed in.
 *  `t` is the calling page's, on the `main` catalog. */
export async function completeCodeSignIn(t: (key: string) => string, verify: () => Promise<AuthResult>): Promise<AuthResult | undefined> {
  const attempt = sessionCoordinator.beginInteractiveLogin()
  const result = await verify()
  if (!result.success) return { ...result, error: result.error ?? t('auth.verifyFailed') }
  if (!result.session) return undefined
  let stored = true
  // The coordinator already logs why the local save failed.
  await sessionCoordinator.acceptInteractiveSession(attempt, result.session).catch(() => { stored = false })
  return stored ? undefined : { success: false, error: t('auth.sessionStorageFailed') }
}
