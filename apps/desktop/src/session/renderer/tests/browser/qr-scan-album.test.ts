import { afterEach, beforeEach, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import QRCode from 'qrcode'
import { createContactQrPayload, createGuguQrUrl } from '@gugu/core/shared/qrPayload'
import { hostCatalog } from '../../../../../shared/host-localization'
import { runQrScan } from '@/platform/capacitorQrScan'
import { PlatformError } from '@/platform/errors'
import { resolveQrScanRoute } from '@/lib/qrScanRoute'
import '@/styles/tokens.css'

const labels = hostCatalog('en-US').barcodeScan

// A live stream of a blank picture stands in for the camera: real <video> playback, nothing to decode.
function blankCamera(): MediaStream {
  const canvas = document.createElement('canvas')
  canvas.width = 640
  canvas.height = 480
  const context = canvas.getContext('2d')!
  context.fillStyle = '#555'
  context.fillRect(0, 0, canvas.width, canvas.height)
  return canvas.captureStream(10)
}

async function photo(width: number, height: number, qr?: string): Promise<File> {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')!
  context.fillStyle = '#d8d2c8'
  context.fillRect(0, 0, width, height)
  if (qr) {
    // A phone photo: the code sits off-centre on a wide picture, well over the 640 px the decoder scales to.
    const code = document.createElement('canvas')
    await QRCode.toCanvas(code, qr, { width: Math.round(width * 0.55), margin: 4 })
    context.drawImage(code, Math.round(width * 0.3), Math.round(height * 0.25))
  }
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
  return new File([blob!], qr ? 'qr.png' : 'no-qr.png', { type: 'image/png' })
}

function overlay() { return document.querySelector<HTMLElement>('.gugu-scan-overlay') }
function choose(file: File) {
  const input = overlay()!.querySelector<HTMLInputElement>('[data-testid="scan-album-input"]')!
  const transfer = new DataTransfer()
  transfer.items.add(file)
  input.files = transfer.files
  input.dispatchEvent(new Event('change'))
}
const buttons = () => [...overlay()!.querySelectorAll<HTMLButtonElement>('.gugu-scan-button')]

let stream: MediaStream
beforeEach(async () => {
  await page.viewport(390, 844)
  stream = blankCamera()
})
afterEach(() => overlay()?.remove())

it('offers Photos beside Cancel and opens the system picture picker', async () => {
  const { default: jsQR } = await import('jsqr')
  const scan = runQrScan(jsQR, stream, labels)
  expect(buttons().map(button => button.textContent)).toEqual([labels.album, labels.cancel])
  const input = overlay()!.querySelector<HTMLInputElement>('[data-testid="scan-album-input"]')!
  expect(input.accept).toBe('image/*')
  let opened = false
  input.addEventListener('click', event => { opened = true; event.preventDefault() })
  buttons()[0].click()
  expect(opened).toBe(true)
  buttons()[1].click()
  await expect(scan).resolves.toBeNull()
  expect(overlay()).toBeNull()
})

it('decodes a QR code from a large album photo with the camera decoder and resolves the scan', async () => {
  const { default: jsQR } = await import('jsqr')
  const contact = createGuguQrUrl(createContactQrPayload(123456))
  const scan = runQrScan(jsQR, stream, labels)
  choose(await photo(4032, 3024, contact))
  const raw = await scan
  expect(raw).toBe(contact)
  expect(resolveQrScanRoute(raw!)).toEqual({ nav: 'add_friend', query: '123456' })
  expect(overlay()).toBeNull()
  expect(stream.getTracks().every(track => track.readyState === 'ended')).toBe(true)
})

it('says so and keeps scanning when the picture holds no QR code', async () => {
  const { default: jsQR } = await import('jsqr')
  let done = false
  const scan = runQrScan(jsQR, stream, labels).finally(() => { done = true })
  choose(await photo(3024, 4032))
  await expect.poll(() => overlay()?.querySelector('.gugu-scan-hint')?.textContent).toBe(labels.noCodeInPicture)
  expect(done).toBe(false)
  expect(stream.getVideoTracks()[0].readyState).toBe('live')
  buttons()[1].click()
  await expect(scan).resolves.toBeNull()
})

it('fails loudly when the chosen file is not a readable picture', async () => {
  const { default: jsQR } = await import('jsqr')
  const scan = runQrScan(jsQR, stream, labels)
  choose(new File([new Uint8Array([1, 2, 3])], 'broken.png', { type: 'image/png' }))
  await expect(scan).rejects.toSatisfy(error => error instanceof PlatformError && error.code === 'BARCODE_SCAN_FAILED')
  expect(overlay()).toBeNull()
})
