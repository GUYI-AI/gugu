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
export function runQrScan(jsQR: JsQR, stream: MediaStream, labels: ScanLabels): Promise<string | null> {
  return new Promise<string | null>((resolve, reject) => {
    let settled = false
    let frame = 0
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
    // 相册 = 系统图片选择器,和聊天输入框的「相册」同一种 file input(只写 image/*:写多个类型时 Android 壳退回成文件选择器)。
    const picker = document.createElement('input')
    picker.type = 'file'
    picker.accept = 'image/*'
    picker.hidden = true
    picker.dataset.testid = 'scan-album-input'

    const settle = (done: () => void) => {
      if (settled) return
      settled = true
      cancelAnimationFrame(frame)
      for (const track of stream.getTracks()) track.stop()
      document.body.classList.remove('barcode-scanner-active')
      overlay.remove()
      done()
    }
    const finish = (value: string | null) => settle(() => resolve(value))
    // fail-loud (#1122): a camera that cannot play or a picture that cannot be read is a real error, not a cancel.
    const fail = (err: unknown) => settle(() => reject(new PlatformError('BARCODE_SCAN_FAILED', { cause: err })))

    const scan = () => {
      if (settled) return
      const code = video.videoWidth ? decodeQr(jsQR, canvas, video, video.videoWidth, video.videoHeight) : null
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
    video.srcObject = stream
    document.body.classList.add('barcode-scanner-active')
    document.body.appendChild(overlay)
    video.play().then(scan, fail)
  })
}
