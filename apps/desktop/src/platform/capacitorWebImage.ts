import { CapacitorHttp } from '@capacitor/core'
import { publicWebUrl } from '@gugu/core/shared/publicWebHost'

const MAX_BYTES = 20 * 1024 ** 2
const TIMEOUT_MS = 15_000
const MAX_REDIRECTS = 5

/**
 * @@@phone-web-image - the phone's `fetchWebImage`, through the native client: the page's own fetch cannot read a site
 * that sends no CORS headers (GitHub's avatar redirect among them), so such a picture could be drawn but never kept.
 * Same rules as the desktop's (electron/web-image-host.ts): public hosts only, every redirect checked, images only,
 * at most 20 MB, no Referer.
 */
export async function fetchPhoneWebImage(href: string): Promise<Blob> {
  let url = publicWebUrl(href)
  for (let hop = 0; ; hop++) {
    if (!url) throw new Error('Pictures are only fetched from public web addresses')
    const response = await CapacitorHttp.get({
      url: url.href, headers: { Accept: 'image/*' }, responseType: 'blob', disableRedirects: true,
      connectTimeout: TIMEOUT_MS, readTimeout: TIMEOUT_MS,
    })
    const header = (name: string) => Object.entries(response.headers).find(([key]) => key.toLowerCase() === name)?.[1]
    if (response.status >= 300 && response.status < 400) {
      if (hop >= MAX_REDIRECTS) throw new Error('The picture\'s address redirects too many times')
      const location = header('location')
      url = location ? publicWebUrl(new URL(location, url).href) : null
      continue
    }
    if (response.status < 200 || response.status >= 300) throw new Error(`The picture's site answered ${response.status}`)
    const type = (header('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
    if (!type.startsWith('image/')) throw new Error(`Not a picture (${type || 'no type'})`)
    // The bridge hands the bytes over as base64: four characters for three bytes.
    const base64 = String(response.data).replace(/\s/g, '')
    if (base64.length > (MAX_BYTES * 4) / 3 + 4) throw new Error('The picture is larger than 20 MB')
    return new Blob([Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))], { type })
  }
}
