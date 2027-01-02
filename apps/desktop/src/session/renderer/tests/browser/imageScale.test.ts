import { describe, expect, it } from 'vitest'
import { imageCommandHandlers, imagePreview, imageSize, markAiPicture, scaleImage } from '@/lib/imagePreview'
import { aiImageMark } from '../../../../../shared/ai-image-mark'

async function picture(width: number, height: number, type = 'image/png'): Promise<Blob> {
  const canvas = new OffscreenCanvas(width, height)
  const context = canvas.getContext('2d')!
  context.fillStyle = '#c33'; context.fillRect(0, 0, width, height)
  return await canvas.convertToBlob({ type })
}

async function sizeOf(blob: Blob): Promise<[number, number]> {
  const bitmap = await createImageBitmap(blob)
  try { return [bitmap.width, bitmap.height] } finally { bitmap.close() }
}

describe('scaleImage: the one image scaler for the renderer and for Electron main', () => {
  it('draws a preview no wider than 560 px, as WebP', async () => {
    const preview = await imagePreview(await picture(1200, 800))
    expect(preview.type).toBe('image/webp')
    expect(await sizeOf(preview)).toEqual([560, 373])
  })

  it('fits the long edge for main\'s shrink and writes JPEG at the given quality', async () => {
    const scaled = await scaleImage(await picture(800, 1200, 'image/jpeg'), { fit: 'edge', max: 1024, type: 'image/jpeg', quality: 0.72 })
    expect([scaled.width, scaled.height]).toEqual([683, 1024])
    expect(scaled.blob.type).toBe('image/jpeg')
    expect(await sizeOf(scaled.blob)).toEqual([683, 1024])
  })

  it('smooths a large reduction: a noisy photo\'s preview is not the speckled, larger one the default smoothing draws', async () => {
    const canvas = new OffscreenCanvas(4032, 3024), context = canvas.getContext('2d')!
    const pixels = context.createImageData(4032, 3024)
    for (let i = 0; i < pixels.data.length; i += 4) { const v = 120 + Math.floor(Math.random() * 40); pixels.data.set([v, v, v, 255], i) }
    context.putImageData(pixels, 0, 0)
    const photo = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 })
    const bitmap = await createImageBitmap(photo), aliased = new OffscreenCanvas(560, 420)
    aliased.getContext('2d')!.drawImage(bitmap, 0, 0, 560, 420); bitmap.close()
    const speckled = await aliased.convertToBlob({ type: 'image/webp' })
    expect((await imagePreview(photo)).size).toBeLessThan(speckled.size / 2)
  })

  it('never enlarges a small image', async () => {
    expect(await sizeOf(await imagePreview(await picture(300, 200)))).toEqual([300, 200])
  })

  it('answers main\'s `images` command with bytes main can upload', async () => {
    const bytes = new Uint8Array(await (await picture(1200, 800)).arrayBuffer())
    const answer = await imageCommandHandlers.scale({ bytes, contentType: 'image/png', fit: 'width', max: 560, type: 'image/webp' })
    expect(answer.type).toBe('image/webp')
    expect([answer.width, answer.height]).toEqual([560, 373])
    expect(await sizeOf(new Blob([answer.bytes], { type: answer.type }))).toEqual([560, 373])
  })

  it('draws main\'s SVG at the size asked for, however small its markup says it is', async () => {
    const bytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 12"><rect width="24" height="12" fill="#c33"/></svg>')
    const answer = await imageCommandHandlers.scale({ bytes, contentType: 'image/svg+xml', fit: 'edge', max: 256, type: 'image/webp' })
    expect([answer.width, answer.height]).toEqual([256, 128])
    expect(await sizeOf(new Blob([answer.bytes], { type: answer.type }))).toEqual([256, 128])
  })

  it('rejects bytes it cannot decode', async () => {
    await expect(imageCommandHandlers.scale({ bytes: new Uint8Array([1, 2, 3]), contentType: 'image/jpeg', fit: 'width', max: 560, type: 'image/webp' })).rejects.toThrow()
  })
})

describe('markAiPicture: the AI-generated label on a picture the desktop made', () => {
  for (const type of ['image/png', 'image/jpeg', 'image/webp']) {
    it(`draws the words in the lower right corner of a ${type}, same size and format, nowhere else`, async () => {
      const marked = await markAiPicture(await picture(1024, 768, type))
      expect(marked.type).toBe(type)
      const bitmap = await createImageBitmap(marked), canvas = new OffscreenCanvas(bitmap.width, bitmap.height), context = canvas.getContext('2d')!
      context.drawImage(bitmap, 0, 0); bitmap.close()
      expect([canvas.width, canvas.height]).toEqual([1024, 768])
      const { plate } = aiImageMark(1024, 768)
      const red = (x: number, y: number) => context.getImageData(x, y, 1, 1).data[0]!
      // The fill is #cc3333: the dark plate dims it, the white words lift its green, the rest of the picture keeps it.
      expect(red(10, 10)).toBeGreaterThan(190)
      expect(red(1022, 766)).toBeGreaterThan(190)
      const inside = context.getImageData(Math.ceil(plate.x), Math.ceil(plate.y), Math.floor(plate.width) - 1, Math.floor(plate.height) - 1).data
      let white = 0, dimmed = 0
      for (let i = 0; i < inside.length; i += 4) {
        if (inside[i + 1]! > 220) white++
        else if (inside[i]! < 140) dimmed++
      }
      expect(white).toBeGreaterThan(200)
      expect(dimmed).toBeGreaterThan(1000)
    })
  }

  it('answers main\'s `images` command, and rejects bytes it cannot decode', async () => {
    const bytes = new Uint8Array(await (await picture(640, 480)).arrayBuffer())
    const answer = await imageCommandHandlers.mark({ bytes, contentType: 'image/png' })
    expect(await sizeOf(new Blob([answer.bytes], { type: 'image/png' }))).toEqual([640, 480])
    await expect(imageCommandHandlers.mark({ bytes: new Uint8Array([1, 2, 3]), contentType: 'image/png' })).rejects.toThrow()
  })
})

describe('imageSize: the size a sent picture carries on its message', () => {
  const svg = (attributes: string) => new Blob([`<svg xmlns="http://www.w3.org/2000/svg" ${attributes}><rect width="10" height="10"/></svg>`], { type: 'image/svg+xml' })

  it('measures a decoded picture by its pixels', async () => {
    expect(await imageSize(await picture(320, 180))).toEqual({ width: 320, height: 180 })
  })

  it('measures an SVG by its width and height, else by its viewBox, keeping its shape', async () => {
    expect(await imageSize(svg('width="120" height="60px"'))).toEqual({ width: 120, height: 60 })
    // Only a viewBox: no size of its own, drawn 0×0 if its message carries none.
    expect(await imageSize(svg('viewBox="0 0 400 200"'))).toEqual({ width: 400, height: 200 })
    expect(await imageSize(svg('width="100" viewBox="0,0,400,200"'))).toEqual({ width: 100, height: 50 })
    expect(await imageSize(svg('width="50%" viewBox="0 0 30 90.4"'))).toEqual({ width: 30, height: 90 })
    expect(await imageSize(svg(''))).toBeUndefined()
  })

  it('knows an .svg by its name whatever type it comes with', async () => {
    const body = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><rect/></svg>'
    for (const type of ['', 'application/octet-stream', 'image/svg+xml; charset=utf-8'])
      expect(await imageSize(new File([body], 'diagram.svg', { type }))).toEqual({ width: 400, height: 200 })
  })

  it('a file that cannot be read has no size: the send goes on without one', async () => {
    const unreadable = new File(['<svg viewBox="0 0 400 200"/>'], 'gone.svg', { type: 'image/svg+xml' })
    unreadable.slice = () => ({ arrayBuffer: () => Promise.reject(new DOMException('gone', 'NotReadableError')) }) as unknown as Blob
    await expect(imageSize(unreadable)).resolves.toBeUndefined()
  })
})
