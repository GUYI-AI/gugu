/**
 * GUGU_SITE_ORIGIN at build time (packages/core/src/shared/siteOrigin.ts): empty = this backend has no website;
 * otherwise an https origin, baked as its bare origin. Anything else stops the build: a typo would bake links that
 * lead nowhere into every share link and the login page.
 */
export function siteOriginSetting(value: string): string {
  const text = value.trim()
  if (!text) return ''
  let url: URL
  try { url = new URL(text) } catch { throw new Error(`GUGU_SITE_ORIGIN is not a URL: ${JSON.stringify(text)}`) }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error(`GUGU_SITE_ORIGIN must be an https origin with no path (https://example.com), got ${JSON.stringify(text)}`)
  }
  return url.origin
}
