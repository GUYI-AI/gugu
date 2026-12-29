import { platform } from '../../platform'
import { replica } from '../replica'
import { rendererLogger } from '../log'
import { attachmentCache, attachmentCacheOrigin, putAttachment } from '../fileAccess'

const reading = new Map<string, Promise<Blob>>()

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * A picture a message names by a web address: fetched once per device (`platform.fetchWebImage`: no cookies, no Referer)
 * and kept in the attachments' cache under its address's digest, inside the same byte budget; a restart reads it from
 * there. A site that later serves other bytes at the same address is not asked again: a message's picture stays the one
 * first drawn here. Two pictures of one address on screen share one read.
 */
function webImageBlob(url: string): Promise<Blob> {
  let read = reading.get(url)
  if (!read) {
    read = (async () => {
      const key = `${attachmentCacheOrigin}/web/${await sha256Hex(url)}`
      const kept = await (await attachmentCache()).match(key)
      if (kept) return kept.blob()
      const blob = await platform.fetchWebImage(url)
      await putAttachment(key, blob)
      return blob
    })().finally(() => reading.delete(url))
    reading.set(url, read)
  }
  return read
}

/**
 * A message's web picture as a surface shows it: read once per device (webImageBlob), the same entry for every bubble that
 * shows the address; a picture nobody shows leaves memory after five minutes (its bytes stay in the cache).
 */
export const webPicture = replica({
  name: 'web-picture',
  scope: 'device',
  read: (_device: string, url: string) => webImageBlob(url),
  fresh: Infinity,
  keep: 5 * 60_000,
})

const ICON_STALE_MS = 7 * 24 * 3600_000
const ICON_KEPT_AT = 'x-gugu-kept-at'
const iconLog = rendererLogger('market-icons')
const iconKey = async (url: string) => `${attachmentCacheOrigin}/icon/${await sha256Hex(url)}`
/** In-flight copies and sites that denied a browser read this run. */
const keeping = new Set<string>()
const iconStale = (kept: Response) => Date.now() - Number(kept.headers.get(ICON_KEPT_AT)) > ICON_STALE_MS

/**
 * A public App, connector or skill publisher icon, keyed by its full address. The first time
 * that is the site's own address, drawn by the page as any picture; `keepMarketIcon` then keeps the bytes, in the
 * attachments' cache and its byte budget, and every later draw is from them: no request, offline and after a restart.
 * Unlike a message's picture, a market icon follows its site: a copy older than a week is read again behind the draw.
 */
export const marketIcon = replica({
  name: 'market-icon',
  scope: 'device',
  read: async (_device: string, url: string) => {
    const kept = await (await attachmentCache()).match(await iconKey(url))
    if (!kept) return url
    if (iconStale(kept)) void keepMarketIcon(url)
    return URL.createObjectURL(await kept.blob())
  },
  fresh: Infinity,
  keep: Infinity,
})

export async function keepMarketIcon(url: string): Promise<void> {
  if (keeping.has(url)) return
  keeping.add(url)
  try {
    const key = await iconKey(url)
    const kept = await (await attachmentCache()).match(key)
    // Another card with the same address may have kept it already.
    if (!kept || iconStale(kept)) {
      const blob = await platform.fetchWebImage(url)
      await putAttachment(key, blob, { [ICON_KEPT_AT]: String(Date.now()) })
      marketIcon.at(url).set(URL.createObjectURL(blob))
    }
    keeping.delete(url)
  } catch (error) {
    // A desktop fetch can time out even though the page drew the icon. Let the next load try again.
    // Browsers and phones cannot keep a cross-origin image without the publisher’s CORS permission.
    if (platform.kind === 'electron') keeping.delete(url)
    iconLog.warn({ url, error }, 'market icon not kept')
  }
}
