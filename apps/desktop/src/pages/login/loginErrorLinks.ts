import { OFFICIAL_SITE_ORIGIN, siteOrigin } from '@gugu/core/shared/siteOrigin'

const BARE_HK_ADDRESS = `${new URL(OFFICIAL_SITE_ORIGIN).host}/hk`
const BARE_HK_PREFIX = /(?:^|[\s([{"'“‘（【「『，。！？；、])$/u
const BARE_HK_SUFFIX = /^(?:$|[\s)\]}"'”’）】」』，。！？；、]|[.,;!?](?=$|[\s)\]}"'”’）】」』，。！？；、]))/u
// Mask whole URL-like tokens, including their quotes and brackets, before finding bare addresses.
const URL_TOKEN = /(?:[a-z][a-z0-9+.-]*:|\/\/|[?#]|[^\s()[\]{}<>"'“”‘’，。！？；、（）【】「」『』]+[/?#=])[^\s]*/gi

type LoginErrorPart = { text: string; href?: string }

type Span = { start: number; end: number }

/** The bare recovery address counts only on the official site, standing alone (not inside another URL-like token). */
function bareRecoveryLink(message: string, index: number, text: string, urlTokens: Span[], officialSite: boolean): boolean {
  return officialSite && !urlTokens.some(token => token.start < index && index < token.end)
    && BARE_HK_PREFIX.test(message.slice(0, index)) && BARE_HK_SUFFIX.test(message.slice(index + text.length))
}

/** An HTTPS URL on the build's site, without credentials or port; anything else stays text. */
function siteHref(address: string, siteHost: string | null): string | null {
  let url: URL
  try { url = new URL(address) } catch { return null }
  if (url.protocol !== 'https:' || url.hostname !== siteHost || url.username || url.password || url.port) return null
  return url.href
}

/**
 * Login errors link HTTPS URLs on this build's site (siteOrigin.ts) and, on the official site only, the one bare
 * Hong Kong recovery address its backend writes. A build without a site links nothing.
 */
export function loginErrorParts(message: string): LoginErrorPart[] {
  const site = siteOrigin()
  const siteHost = site ? new URL(site).hostname : null
  const officialSite = site === OFFICIAL_SITE_ORIGIN
  const parts: LoginErrorPart[] = []
  const urlTokens = [...message.matchAll(URL_TOKEN)].map(match => ({ start: match.index, end: match.index + match[0].length }))
  let start = 0
  for (const match of message.matchAll(/https?:\/\/[^\s<>"'，。！？；、）】」』]+|gugu\.nextmind\.space\/hk/gi)) {
    const text = match[0].replace(/[)\]},.;!?]+$/u, '')
    const bare = text.toLowerCase() === BARE_HK_ADDRESS && text.endsWith('/hk')
    if (bare && !bareRecoveryLink(message, match.index, text, urlTokens, officialSite)) continue
    const href = siteHref(bare ? `https://${BARE_HK_ADDRESS}` : text, siteHost)
    if (!href) continue
    if (match.index > start) parts.push({ text: message.slice(start, match.index) })
    parts.push({ text, href })
    start = match.index + text.length
  }
  if (start < message.length || !parts.length) parts.push({ text: message.slice(start) })
  return parts
}
