import { handleIpc } from '@gugu/core/shared/ipcError'
import { ipcMain } from 'electron'
import { egress } from '@gugu/core/shared/egress'
import { publicWebUrl } from '@gugu/core/shared/publicWebHost'

const MAX_BYTES = 20 * 1024 ** 2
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
    if (!response.ok) throw new Error(`The picture's site answered ${response.status}`)
    const contentType = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
    if (!contentType.startsWith('image/')) throw new Error(`Not a picture (${contentType || 'no type'})`)
    if (Number(response.headers.get('content-length') ?? 0) > MAX_BYTES) throw new Error('The picture is larger than 20 MB')
    return { bytes: await bodyUpTo(response, MAX_BYTES), contentType }
  }
}

async function bodyUpTo(response: Response, max: number): Promise<Uint8Array> {
  const reader = response.body?.getReader()
  if (!reader) return new Uint8Array()
  const parts: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel()
      throw new Error('The picture is larger than 20 MB')
    }
    parts.push(value)
  }
  const bytes = new Uint8Array(size)
  let at = 0
  for (const part of parts) { bytes.set(part, at); at += part.byteLength }
  return bytes
}

export function registerWebImageHost(): void {
  handleIpc(ipcMain, 'web-image:fetch', (_event, href: unknown) => fetchWebImage(String(href)))
}
