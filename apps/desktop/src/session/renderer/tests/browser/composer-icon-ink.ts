import { expect } from 'vitest'
import { page } from 'vitest/browser'

const capture = import.meta.env.VITE_MICROPHONE_CAPTURE

/** Read actual rasterized ink; keep position and glyph geometry, isolate only colors and visibility. */
async function readInk(toolbar: HTMLElement, icon: SVGElement, name: string) {
  const style = document.createElement('style')
  style.textContent = `
    [data-ink-measure] { background: white !important; }
    [data-ink-measure] *, [data-ink-measure] *::before, [data-ink-measure] *::after { visibility: hidden !important; }
    [data-ink-measure] [data-ink-icon], [data-ink-measure] [data-ink-icon] * { visibility: visible !important; color: black !important; }
  `
  document.head.append(style)
  toolbar.setAttribute('data-ink-measure', '')
  icon.setAttribute('data-ink-icon', '')
  try {
    const png = capture
      ? (await page.screenshot({ element: toolbar, path: `__screenshots__/microphone/${capture}/${name}.png`, base64: true })).base64
      : await page.screenshot({ element: toolbar, base64: true, save: false })
    const image = new Image()
    image.src = `data:image/png;base64,${png}`
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    const context = canvas.getContext('2d')!
    context.drawImage(image, 0, 0)
    const dpr = window.devicePixelRatio
    const toolbarBox = toolbar.getBoundingClientRect(), iconBox = icon.getBoundingClientRect()
    expect(Math.abs(canvas.width / dpr - toolbarBox.width)).toBeLessThanOrEqual(1)
    // Use the SVG box only to choose the image columns, never to compute its painted vertical bounds.
    const left = Math.max(0, Math.floor((iconBox.left - toolbarBox.left - 1) * dpr))
    const right = Math.min(canvas.width, Math.ceil((iconBox.right - toolbarBox.left + 1) * dpr))
    const width = right - left
    const { data } = context.getImageData(left, 0, width, canvas.height)
    let first = Infinity, last = -Infinity
    for (let i = 0; i < data.length; i += 4) {
      // Count antialiased edges down to ~6% ink; the isolated background is white.
      if (data[i]! + data[i + 1]! + data[i + 2]! > 720) continue
      const row = Math.floor(i / 4 / width)
      first = Math.min(first, row)
      last = row
    }
    expect(last, `${name}: rasterized ink exists`).toBeGreaterThan(first)
    return { dpr, top: first / dpr, bottom: (last + 1) / dpr, center: (first + last + 1) / (2 * dpr) }
  } finally {
    icon.removeAttribute('data-ink-icon')
    toolbar.removeAttribute('data-ink-measure')
    style.remove()
  }
}

export async function expectDesktopMicrophoneLower(toolbar: HTMLElement, name: string, buttons: Record<string, Element | null>) {
  const ink = Object.entries(buttons).map(([id, button]) => [id, button?.querySelector('svg')] as const)
  const measurements: Record<string, Awaited<ReturnType<typeof readInk>> | null> = {}
  for (const [id, icon] of ink) measurements[id] = icon ? await readInk(toolbar, icon, `${name}-${id}-ink`) : null
  const micInk = measurements.mic
  const references = Object.entries(measurements).filter(([id, ink]) => id !== 'mic' && ink)
  expect(micInk).toBeTruthy()
  expect(references.length).toBeGreaterThan(0)
  for (const [id, reference] of references) {
    const offset = micInk!.center - reference!.center
    // A one-device-pixel difference in rasterized edges can move the measured center by half a pixel.
    expect.soft(Math.abs(offset - 1), `${name}: microphone offset from ${id} is ${offset}px`).toBeLessThanOrEqual(0.5 / micInk!.dpr)
  }
}

/**
 * Compare the same real mobile icon with/without only its optical translation.
 * Ordinary Vitest may shrink a tall phone iframe to fit its own viewport;
 * raster measurement is reserved for capture mode's full-sized DPR4 surface.
 */
export async function expectPhoneMicrophoneLower(composer: HTMLElement, name: string, button: Element) {
  const icon = button.querySelector('svg')!
  const y = icon.getBoundingClientRect().y
  const painted = capture ? await readInk(composer, icon, `${name}-mic-ink`) : null
  const original = icon.style.translate
  try {
    icon.style.translate = 'none'
    expect.soft(y - icon.getBoundingClientRect().y, `${name}: SVG y offset`).toBeCloseTo(1, 5)
    if (painted) {
      const centered = await readInk(composer, icon, `${name}-mic-unshifted-ink`)
      expect.soft(painted.top - centered.top, `${name}: rasterized microphone top`).toBeCloseTo(1, 5)
      expect.soft(painted.bottom - centered.bottom, `${name}: rasterized microphone bottom`).toBeCloseTo(1, 5)
    }
  } finally {
    icon.style.translate = original
  }
}
