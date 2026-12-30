import type jsQRType from 'jsqr'
import type { HostCatalog } from '../../shared/host-localization'
import { PlatformError } from './errors'

type JsQR = typeof jsQRType
type ScanLabels = HostCatalog['barcodeScan']

// @@@scan-decode - the one decoder for camera frames and album pictures: scaled to 640 px on the long side
// (enough for a QR code across the frame; a 4000 px photo straight into jsQR is slow and often misses), then jsQR.
export function decodeQr(jsQR: JsQR, canvas: HTMLCanvasElement, source: CanvasImageSource, width: number, height: number): string | null {
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  const scale = Math.min(1, 640 / Math.max(width, height))
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  context.drawImage(source, 0, 0, canvas.width, canvas.height)
  return jsQR(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height, { inversionAttempts: 'dontInvert' })?.data || null
}

/**
 * @@@scan (#537-A) - the WebView films and decodes the QR code itself: no native scanner, no barcode models in the app.
 * The overlay plays the camera full screen under a frame; its Photos button hands a picture from the album to the same
 * decoder. A decoded code, from either, resolves the scan; Cancel resolves null.
 */
export function runQrScan(jsQR: JsQR, openCamera: () => Promise<MediaStream>, labels: ScanLabels): Promise<string | null> {
  return new Promise<string | null>((resolve, reject) => {
    let settled = false
    let frame = 0
    let stream: MediaStream | null = null
    // One camera opening at a time, the first included: a second opener racing it would leave a camera nobody stops.
    let opening = false
    const video = document.createElement('video')
    const canvas = document.createElement('canvas')
    const overlay = document.createElement('div')
    overlay.className = 'gugu-scan-overlay'
    const frameBox = document.createElement('div')
    frameBox.className = 'gugu-scan-frame'
    const hint = document.createElement('div')
    hint.className = 'gugu-scan-hint'
    hint.textContent = labels.hint
    const actions = document.createElement('div')
    actions.className = 'gugu-scan-actions'
    const button = (label: string, onClick: () => void) => {
      const element = document.createElement('button')
      element.type = 'button'
      element.className = 'gugu-scan-button'
      element.textContent = label
      element.addEventListener('click', onClick)
      return element
    }
    // 相册 = 单选的 image/* file input,Capacitor 把它交给系统默认的图片选择器(聊天输入框的「相册」是多选那一种)。
    const picker = document.createElement('input')
    picker.type = 'file'
    picker.accept = 'image/*'
    picker.hidden = true
    picker.dataset.testid = 'scan-album-input'

    const stopCamera = () => { for (const track of stream?.getTracks() ?? []) track.stop() }
    const settle = (done: () => void) => {
      if (settled) return
      settled = true
      cancelAnimationFrame(frame)
      document.removeEventListener('visibilitychange', resume)
      stopCamera()
      document.body.classList.remove('barcode-scanner-active')
      overlay.remove()
      done()
    }
    const finish = (value: string | null) => settle(() => resolve(value))
    // fail-loud (#1122): a camera that cannot (re)open or play, or a picture that cannot be read, is a real error, not a cancel.
    const fail = (err: unknown) => settle(() => reject(new PlatformError('BARCODE_SCAN_FAILED', { cause: err })))

    const attach = async () => {
      const next = await openCamera()
      if (settled) { for (const track of next.getTracks()) track.stop(); return }
      stream = next
      for (const track of next.getVideoTracks()) track.addEventListener('ended', () => { void resume() })
      video.srcObject = next
      await video.play()
    }
    // @@@scan-reclaim - opening the album sends the app to the background, and Android (9+) takes the camera back: the
    // track ends or the picture freezes. Back in front, a camera that is not live and playing is opened again; if that
    // fails, the scan fails loudly — ❌ a frozen frame the loop keeps decoding forever.
    async function resume() {
      if (settled || opening || document.visibilityState !== 'visible') return
      const live = stream?.getVideoTracks().every(track => track.readyState === 'live' && !track.muted) && !video.paused
      if (live) return
      opening = true
      stopCamera()
      try { await attach() } catch (err) { fail(err) } finally { opening = false }
    }

    const scan = () => {
      if (settled) return
      const code = video.videoWidth && !video.paused ? decodeQr(jsQR, canvas, video, video.videoWidth, video.videoHeight) : null
      if (code) finish(code)
      else frame = requestAnimationFrame(scan)
    }
    const scanPicture = async (file: File) => {
      const picture = await createImageBitmap(file)
      const code = decodeQr(jsQR, canvas, picture, picture.width, picture.height)
      picture.close()
      if (code) finish(code)
      // No code in the picture: say so where the user is looking, and keep the camera scanning.
      else hint.textContent = labels.noCodeInPicture
    }
    picker.addEventListener('change', () => {
      const file = picker.files?.[0]
      picker.value = ''
      if (file) scanPicture(file).catch(fail)
    })

    actions.append(button(labels.album, () => picker.click()), button(labels.cancel, () => finish(null)))
    overlay.append(video, frameBox, hint, actions, picker)
    video.className = 'gugu-scan-video'
    video.muted = true
    video.playsInline = true
    document.body.classList.add('barcode-scanner-active')
    document.body.appendChild(overlay)
    document.addEventListener('visibilitychange', resume)
    opening = true
    // A trip to the background during the first opening was ignored above: check the camera once it is open.
    attach().finally(() => { opening = false }).then(() => { scan(); void resume() }, fail)
  })
}
