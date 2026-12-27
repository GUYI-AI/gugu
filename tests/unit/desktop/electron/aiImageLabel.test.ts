import sharp from 'sharp'
import { describe, expect, test } from 'vitest'
import { labelAiImage } from '../../../../apps/desktop/electron/sessionpage/ai-image-label'

const flat = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: { r: 40, g: 120, b: 200 } } })

/** The box of the pixels that are no longer the flat background. */
async function changed(bytes: Uint8Array) {
  const { data, info } = await sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  let left = info.width, top = info.height, right = 0, bottom = 0, white = { top: info.height, bottom: 0 }
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      const at = (y * info.width + x) * 3, [r, g, b] = [data[at]!, data[at + 1]!, data[at + 2]!]
      if (Math.abs(r - 40) + Math.abs(g - 120) + Math.abs(b - 200) < 30) continue
      left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y)
      if (r > 220 && g > 220 && b > 220) white = { top: Math.min(white.top, y), bottom: Math.max(white.bottom, y) }
    }
  }
  return { left, top, right, bottom, words: white.bottom - white.top + 1 }
}

describe('the label on a generated picture', () => {
  for (const [format, contentType] of [['png', 'image/png'], ['jpeg', 'image/jpeg'], ['webp', 'image/webp']] as const) {
    test(`a ${format} keeps its format and size, says it in the lower right corner and records it in the file`, async () => {
      const source = { bytes: new Uint8Array(await flat(1536, 1024).toFormat(format).toBuffer()), contentType }
      const labelled = await labelAiImage(source, 'api.example.test')

      const metadata = await sharp(labelled.bytes).metadata()
      expect([labelled.contentType, metadata.format, metadata.width, metadata.height]).toEqual([contentType, format, 1536, 1024])
      const box = await changed(labelled.bytes)
      expect(box.left).toBeGreaterThan(1536 / 2)
      expect(box.top).toBeGreaterThan(1024 / 2)
      expect(box.right).toBeLessThan(1536 - 1)
      expect(box.bottom).toBeLessThan(1024 - 1)
      // GB 45438-2025 5.2: no lower than 5% of the shortest side. The tallest characters are what is measured here.
      expect(box.words).toBeGreaterThanOrEqual(1024 * 0.05)

      const xmp = metadata.xmpAsString!
      const record = JSON.parse(/<TC260:AIGC>(.*)<\/TC260:AIGC>/.exec(xmp)![1]!)
      expect(Object.keys(record)).toEqual(['Label', 'ContentProducer', 'ProduceID', 'ReservedCode1', 'ContentPropagator', 'PropagateID', 'ReservedCode2'])
      expect(record).toMatchObject({ Label: '1', ContentProducer: 'api.example.test', ContentPropagator: 'api.example.test' })
      expect(record.PropagateID).toBe(record.ProduceID)
    })
  }
})
