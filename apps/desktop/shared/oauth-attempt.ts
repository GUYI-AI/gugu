import { sitePage } from '@gugu/core/shared/siteOrigin'
import { guguLinkScheme } from '@gugu/core/shared/ui/guguLink'

declare const __GUGU_TIER__: string | undefined

export const OAUTH_ATTEMPT_PARAM = 'gugu_oauth_attempt'
/**
 * The browser leg of Google sign-in returns through this page on the build's site, which hands the code to the App.
 * A build without a site has no such page, so it offers no Google sign-in (googleLogin.available).
 */
export function oauthHandoffUrl(): string | null {
  return sitePage('zh/auth/callback/')
}
/** The schemes a browser may hand a sign-in back to: stable, Beta, a source run, and whatever this build's tier answers to. */
function isHandoffScheme(protocol: string): boolean {
  const own = guguLinkScheme({ tier: typeof __GUGU_TIER__ === 'string' ? __GUGU_TIER__ : undefined, devLaunch: false })
  return ['gugu:', 'gugu-beta:', 'gugu-dev:', `${own}:`].includes(protocol)
}
export const isOAuthAttemptId = (value: unknown): value is string => typeof value === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)

export function oauthAttemptRedirect(base: string, attempt: string): string {
  if (!isOAuthAttemptId(attempt)) throw new Error('Invalid OAuth attempt identifier')
  const url = new URL(base)
  url.searchParams.set(OAUTH_ATTEMPT_PARAM, attempt)
  return url.href
}
export function readOAuthAttempt(raw: string, base: string): string | null {
  try {
    const url = new URL(raw), expected = new URL(base)
    if (url.protocol !== expected.protocol || url.host !== expected.host || url.pathname !== expected.pathname || url.username || url.password) return null
    const values = url.searchParams.getAll(OAUTH_ATTEMPT_PARAM)
    return values.length === 1 && isOAuthAttemptId(values[0]) ? values[0] : null
  } catch { return null }
}
export function isOAuthAttemptRedirect(raw: string, base: string): boolean {
  try {
    const url = new URL(raw)
    if (readOAuthAttempt(raw, base) !== null) return !url.hash && [...url.searchParams.keys()].length === 1
    const handoffUrl = oauthHandoffUrl()
    if (!handoffUrl) return false
    const expected = new URL(base), handoff = new URL(handoffUrl)
    const attempt = url.searchParams.get(OAUTH_ATTEMPT_PARAM)
    return isHandoffScheme(expected.protocol) && expected.host === 'auth' && expected.pathname === '/callback'
      && !expected.username && !expected.password && !expected.search && !expected.hash
      && url.origin === handoff.origin && url.pathname === handoff.pathname && !url.username && !url.password && !url.hash
      && [...url.searchParams.keys()].length === 2 && url.searchParams.getAll('scheme').length === 1
      && url.searchParams.get('scheme') === expected.protocol.slice(0, -1)
      && url.searchParams.getAll(OAUTH_ATTEMPT_PARAM).length === 1 && isOAuthAttemptId(attempt)
      && raw === `${handoffUrl}?scheme=${expected.protocol.slice(0, -1)}&${OAUTH_ATTEMPT_PARAM}=${attempt}`
  } catch { return false }
}

/** Only the outbound browser leg changes; native delivery/PKCE keep one attempt. */
export function oauthHandoffRedirect(native: string): string {
  const callback = new URL(native), base = `${callback.protocol}//auth/callback`
  if (!isHandoffScheme(callback.protocol) || !isOAuthAttemptRedirect(native, base)) throw new Error('Invalid OAuth attempt callback')
  const handoffUrl = oauthHandoffUrl()
  if (!handoffUrl) throw new Error('This build has no website for the OAuth handoff')
  const url = new URL(handoffUrl)
  url.searchParams.set('scheme', callback.protocol.slice(0, -1))
  url.searchParams.set(OAUTH_ATTEMPT_PARAM, callback.searchParams.get(OAUTH_ATTEMPT_PARAM)!)
  return url.href
}
