import type { Keeping } from '../../shared/keeping'
import type { AppPlatform } from './types'
import { createUnsupportedPlatform } from './unsupported'
import { fileBlob } from '@gugu/core/shared/fileResolver'
import { writeBrowserClipboardText } from './browserClipboard'

const base = createUnsupportedPlatform('web', 'web')

/**
 * @@@remote-download (#1892) — a cross-origin URL in `<a download>` is ignored by Chromium and navigates the whole window
 * to the bare file, so the bytes are fetched first and saved through a same-origin object URL: the browser's own download.
 * Web only — the desktop saves through main's save dialog (electron.ts).
 */
async function browserDownload(blob: Blob, filename: string, leave: Keeping): Promise<{ saved: boolean }> {
  leave.handingOver?.()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  // A non-Chromium engine may read the blob URL after the click: revoke a little later.
  setTimeout(() => URL.revokeObjectURL(url), 200)
  return { saved: true }
}

export const webPlatform: AppPlatform = {
  ...base,
  // @@@task-web-host — 网页版有会话页:后端是无头宿主(electron/session/headless),经 WebSocket 接入。
  capabilities: { ...base.capabilities, externalFileOpen: true, sessionHost: true, modelSettings: true, clipboard: true, readingZoomMemory: true },
  writeClipboardText: writeBrowserClipboardText,
  saveFile: browserDownload,
  async openRemoteFile(file, _name, leave) {
    const blob = await fileBlob(file)
    leave.handingOver?.()
    const url = URL.createObjectURL(blob)
    // With `noopener` the browser answers null whether or not it opened: handed to the browser is what counts as opened.
    window.open(url, '_blank', 'noopener,noreferrer')
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  },
}
