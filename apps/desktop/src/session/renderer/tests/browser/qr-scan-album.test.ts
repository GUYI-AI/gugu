import { afterEach, beforeEach, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import QRCode from 'qrcode'
import jsQR from 'jsqr'
import { createContactQrPayload, createGuguQrUrl } from '@gugu/core/shared/qrPayload'
import { hostCatalog } from '../../../../../shared/host-localization'
import { runQrScan } from '@/platform/capacitorQrScan'
import { PlatformError } from '@/platform/errors'
import { resolveQrScanRoute } from '@/lib/qrScanRoute'
import '@/styles/tokens.css'

const labels = hostCatalog('en-US').barcodeScan
const contact = createGuguQrUrl(createContactQrPayload(123456))

// A live stream of a canvas stands in for the camera: real <video> playback. Blank unless it films a QR code.
async function camera(qr?: string): Promise<MediaStream> {
  const canvas = document.createElement('canvas')
  canvas.width = 640
  canvas.height = 480
  const context = canvas.getContext('2d')!
  context.fillStyle = '#555'
  context.fillRect(0, 0, canvas.width, canvas.height)
  if (qr) {
    const code = document.createElement('canvas')
    await QRCode.toCanvas(code, qr, { width: 300, margin: 4 })
    context.drawImage(code, 170, 90)
  }
  return canvas.captureStream(10)
}

async function picture(width: number, height: number, draw: (context: CanvasRenderingContext2D) => Promise<void> | void): Promise<File> {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')!
  context.fillStyle = '#d8d2c8'
  context.fillRect(0, 0, width, height)
  await draw(context)
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
  return new File([blob!], 'picture.png', { type: 'image/png' })
}
async function qrCanvas(value: string, width: number) {
  const code = document.createElement('canvas')
  await QRCode.toCanvas(code, value, { width, margin: 1 })
  return code
}
// A phone photo: the code sits off-centre on a 12 MP picture, far over the 640 px the decoder scales to.
const photoWithCode = () => picture(4032, 3024, async context => context.drawImage(await qrCanvas(contact, 2200), 1200, 700))
const photoWithoutCode = () => picture(3024, 4032, () => {})
// A 1080×2400 screenshot of a contact card: name and number above, the code in a white card in the middle.
const cardScreenshot = () => picture(1080, 2400, async context => {
  context.fillStyle = '#f5f5f5'
  context.fillRect(0, 0, 1080, 2400)
  context.fillStyle = '#fff'
  context.fillRect(140, 700, 800, 1000)
  context.fillStyle = '#222'
  context.font = '56px sans-serif'
  context.fillText('Gugu user', 200, 820)
  context.font = '40px sans-serif'
  context.fillText('Gugu number 123456', 200, 890)
  context.drawImage(await qrCanvas(contact, 560), 260, 960)
})

function overlay() { return document.querySelector<HTMLElement>('.gugu-scan-overlay') }
function choose(file: File) {
  const input = overlay()!.querySelector<HTMLInputElement>('[data-testid="scan-album-input"]')!
  const transfer = new DataTransfer()
  transfer.items.add(file)
  input.files = transfer.files
  input.dispatchEvent(new Event('change'))
}
const buttons = () => [...overlay()!.querySelectorAll<HTMLButtonElement>('.gugu-scan-button')]
const video = () => overlay()!.querySelector('video')!
const playing = () => expect.poll(() => { const v = overlay()?.querySelector('video'); return !!v && !v.paused && v.videoWidth > 0 }).toBe(true)

// What Android does to the camera while the album picker covers the app: the page is hidden and the track ends.
function setVisibility(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  document.dispatchEvent(new Event('visibilitychange'))
}
function reclaim(stream: MediaStream) {
  for (const track of stream.getVideoTracks()) {
    track.stop()
    track.dispatchEvent(new Event('ended'))
  }
}

let opened: MediaStream[]
beforeEach(async () => {
  await page.viewport(390, 844)
  opened = []
})
afterEach(() => {
  overlay()?.remove()
  setVisibility('visible')
})
const openBlank = async () => { const stream = await camera(); opened.push(stream); return stream }

it('offers Photos beside Cancel and opens the system picture picker', async () => {
  const scan = runQrScan(jsQR, openBlank, labels)
  expect(buttons().map(button => button.textContent)).toEqual([labels.album, labels.cancel])
  const input = overlay()!.querySelector<HTMLInputElement>('[data-testid="scan-album-input"]')!
  expect(input.accept).toBe('image/*')
  expect(input.multiple).toBe(false)
  let pickerOpened = false
  input.addEventListener('click', event => { pickerOpened = true; event.preventDefault() })
  buttons()[0].click()
  expect(pickerOpened).toBe(true)
  buttons()[1].click()
  await expect(scan).resolves.toBeNull()
  expect(overlay()).toBeNull()
})

it('decodes a QR code from a large album photo with the camera decoder and resolves the scan', async () => {
  const scan = runQrScan(jsQR, openBlank, labels)
  await playing()
  choose(await photoWithCode())
  const raw = await scan
  expect(raw).toBe(contact)
  expect(resolveQrScanRoute(raw!)).toEqual({ nav: 'add_friend', query: '123456' })
  expect(overlay()).toBeNull()
  expect(opened[0].getTracks().every(track => track.readyState === 'ended')).toBe(true)
})

it('decodes a 1080×2400 screenshot of a contact card', async () => {
  const scan = runQrScan(jsQR, openBlank, labels)
  await playing()
  choose(await cardScreenshot())
  await expect(scan).resolves.toBe(contact)
})

it('says so and keeps scanning when the picture holds no QR code', async () => {
  let done = false
  const scan = runQrScan(jsQR, openBlank, labels).finally(() => { done = true })
  await playing()
  choose(await photoWithoutCode())
  await expect.poll(() => overlay()?.querySelector('.gugu-scan-hint')?.textContent).toBe(labels.noCodeInPicture)
  expect(done).toBe(false)
  expect(opened[0].getVideoTracks()[0].readyState).toBe('live')
  buttons()[1].click()
  await expect(scan).resolves.toBeNull()
})

it('reopens a camera the system took back while the album was open, and scans with it', async () => {
  // The first camera films nothing; the one opened on return films a contact code.
  const openCamera = async () => { const stream = await camera(opened.length ? contact : undefined); opened.push(stream); return stream }
  const scan = runQrScan(jsQR, openCamera, labels)
  await playing()
  setVisibility('hidden')
  reclaim(opened[0])
  // Still behind the picker: nothing is reopened until the app is in front again.
  await new Promise(resolve => setTimeout(resolve, 100))
  expect(opened).toHaveLength(1)
  setVisibility('visible')
  await expect(scan).resolves.toBe(contact)
  expect(opened).toHaveLength(2)
})

it('reopens a camera whose picture froze while the app was behind the album', async () => {
  const scan = runQrScan(jsQR, openBlank, labels)
  await playing()
  setVisibility('hidden')
  video().pause()
  setVisibility('visible')
  await expect.poll(() => opened.length).toBe(2)
  await playing()
  expect(opened[0].getVideoTracks()[0].readyState).toBe('ended')
  buttons()[1].click()
  await expect(scan).resolves.toBeNull()
})

it('opens one camera when the app leaves and returns while the first camera is still opening', async () => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const openCamera = async () => { const stream = await camera(); opened.push(stream); await gate; return stream }
  const scan = runQrScan(jsQR, openCamera, labels)
  await expect.poll(() => opened.length).toBe(1)
  setVisibility('hidden')
  setVisibility('visible')
  release()
  await playing()
  expect(opened).toHaveLength(1)
  buttons()[1].click()
  await expect(scan).resolves.toBeNull()
  expect(opened.flatMap(stream => stream.getTracks()).filter(track => track.readyState === 'live')).toEqual([])
})

it('fails loudly when the taken-back camera cannot be opened again', async () => {
  const openCamera = async () => {
    if (opened.length) throw new DOMException('Could not start video source', 'NotReadableError')
    return openBlank()
  }
  const scan = runQrScan(jsQR, openCamera, labels)
  await playing()
  setVisibility('hidden')
  reclaim(opened[0])
  setVisibility('visible')
  await expect(scan).rejects.toSatisfy(error => error instanceof PlatformError && error.code === 'BARCODE_SCAN_FAILED')
  expect(overlay()).toBeNull()
})

it('fails loudly when the chosen file is not a readable picture', async () => {
  const scan = runQrScan(jsQR, openBlank, labels)
  await playing()
  choose(new File([new Uint8Array([1, 2, 3])], 'broken.png', { type: 'image/png' }))
  await expect(scan).rejects.toSatisfy(error => error instanceof PlatformError && error.code === 'BARCODE_SCAN_FAILED')
  expect(overlay()).toBeNull()
})
