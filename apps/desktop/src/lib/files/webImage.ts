import { platform } from '../../platform'
import { replica } from '../replica'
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
export function webImageBlob(url: string): Promise<Blob> {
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
