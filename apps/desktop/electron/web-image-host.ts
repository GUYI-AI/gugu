import { ipcMain } from 'electron'
import { egress } from '@gugu/core/shared/egress'
import { publicWebUrl } from '@gugu/core/shared/publicWebHost'
import { webPictureBody } from '@gugu/core/shared/webPictureBody'

const TIMEOUT_MS = 15_000
const MAX_REDIRECTS = 5

/**
 * @@@web-image - a picture someone put in a message (`![](https://…)`), fetched for the reader by this process, not by the
 * page (#1536/#1734: a stranger's URL must not learn more than it has to). No cookie jar and no Referer go with it (Node's
 * fetch keeps none), so the site cannot tell who the reader is or where they read it; only public hosts, every redirect
 * checked again, so a message cannot make a device probe its own network. What the site still sees: the device's IP and
 * when it first drew the picture (the page keeps it after, `webImage.ts`). Only an image, at most 20 MB.
 */
export async function fetchWebImage(href: string): Promise<{ bytes: Uint8Array; contentType: string }> {
  let url = publicWebUrl(href)
  for (let hop = 0; ; hop++) {
    if (!url) throw new Error('Pictures are only fetched from public web addresses')
    const response = await egress.fetch(url, { redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer', headers: { Accept: 'image/*' }, timeoutMs: TIMEOUT_MS })
    if (response.status >= 300 && response.status < 400) {
      if (hop >= MAX_REDIRECTS) throw new Error('The picture\'s address redirects too many times')
      const location = response.headers.get('location')
      url = location ? publicWebUrl(new URL(location, url).href) : null
      continue
    }
    return webPictureBody(response)
  }
}

export function registerWebImageHost(): void {
  ipcMain.handle('web-image:fetch', (_event, href: unknown) => fetchWebImage(String(href)))
}
