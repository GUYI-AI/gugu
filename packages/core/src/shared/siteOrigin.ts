/**
 * @@@site-origin - the website this build links to: share and QR links (`<site>/j/?<code>`), the OAuth handoff page,
 * terms and privacy, release notes, the billing dashboard and login-error help. One setting for all of them, baked at
 * build time with the backend (vite.config.mts, GUGU_SITE_ORIGIN), because the site belongs to the backend: its
 * pages resolve codes and accounts of that backend.
 *
 * Unset at build time, it is the official site. Set to an empty value (a community backend without a site of its
 * own, docs/guides/self-hosting.md), there is none: every caller then hides its link or offers what needs no site
 * (QR and share links use the app's own scheme), never pointing a community install at the official site.
 * A source run without the define (unit tests, scripts) gets the official site, like an unset build.
 */
import { ownServer } from '../cloud/ownServer'

export const OFFICIAL_SITE_ORIGIN = 'https://gugu.nextmind.space'

declare const __GUGU_SITE_ORIGIN__: string | undefined

export function siteOrigin(): string | null {
  if (ownServer()) return null // a server the person typed has no site of ours (@@@own-server)
  if (typeof __GUGU_SITE_ORIGIN__ !== 'string') return OFFICIAL_SITE_ORIGIN
  const value = __GUGU_SITE_ORIGIN__.trim()
  return value ? new URL(value).origin : null
}

/** A link this app writes: a page of its site, or an App scheme's (`gugu…://`). Another site's page is that site's. */
export function isOwnLink(url: URL): boolean {
  return url.origin === siteOrigin() || /^gugu(?:-[a-z0-9-]+)?:$/.test(url.protocol)
}

/** A page on this build's site, or null when the build has no site. `path` is relative to the origin. */
export function sitePage(path: string): string | null {
  const origin = siteOrigin()
  return origin ? new URL(path.replace(/^\/+/, ''), `${origin}/`).href : null
}
