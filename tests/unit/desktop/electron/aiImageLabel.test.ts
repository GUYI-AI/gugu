import { crc32 } from 'node:zlib'
import sharp from 'sharp'
import { describe, expect, test } from 'vitest'
import { labelAiImage, nodeDrawAiMark } from '../../../../apps/desktop/electron/sessionpage/ai-image-label'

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

const aigc = (xmp: string) => JSON.parse(/<TC260:AIGC>(.*)<\/TC260:AIGC>/.exec(xmp)![1]!.replace(/&quot;/g, '"'))
const THEIRS = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
  + '<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" dc:format="their-own-word"/>'
  + '<rdf:Description rdf:about="" xmlns:TC260="http://www.tc260.org.cn/ns/AIGC/1.0/"><TC260:AIGC>{&quot;Label&quot;:&quot;1&quot;,&quot;ContentProducer&quot;:&quot;model-vendor&quot;,&quot;ProduceID&quot;:&quot;theirs-1&quot;}</TC260:AIGC></rdf:Description>'
  + '</rdf:RDF></x:xmpmeta>'

describe('the label on a generated picture', () => {
  for (const [format, contentType] of [['png', 'image/png'], ['jpeg', 'image/jpeg'], ['webp', 'image/webp']] as const) {
    test(`a ${format} keeps its format and size, says it in the lower right corner and records it in the file`, async () => {
      const source = { bytes: new Uint8Array(await flat(1536, 1024).toFormat(format).toBuffer()), contentType }
      const labelled = await labelAiImage(source, 'api.example.test', nodeDrawAiMark)

      const metadata = await sharp(labelled.bytes).metadata()
      expect([labelled.contentType, metadata.format, metadata.width, metadata.height]).toEqual([contentType, format, 1536, 1024])
      const box = await changed(labelled.bytes)
      expect(box.left).toBeGreaterThan(1536 / 2)
      expect(box.top).toBeGreaterThan(1024 / 2)
      expect(box.right).toBeLessThan(1536 - 1)
      expect(box.bottom).toBeLessThan(1024 - 1)
      // GB 45438-2025 5.2: no lower than 5% of the shortest side. The tallest characters are what is measured here.
      expect(box.words).toBeGreaterThanOrEqual(1024 * 0.05)

      const record = aigc(metadata.xmpAsString!)
      expect(Object.keys(record)).toEqual(['Label', 'ContentProducer', 'ProduceID', 'ReservedCode1', 'ContentPropagator', 'PropagateID', 'ReservedCode2'])
      expect(record).toMatchObject({ Label: '1', ContentProducer: 'api.example.test', ContentPropagator: 'api.example.test' })
      expect(record.PropagateID).toBe(record.ProduceID)
    })
  }

  for (const [format, contentType] of [['png', 'image/png'], ['jpeg', 'image/jpeg'], ['webp', 'image/webp']] as const) {
    test(`a ${format} lying on its side stands upright, and keeps the records it came with`, async () => {
      const bytes = new Uint8Array(await flat(640, 480).withExif({ IFD0: { Artist: 'their artist' } }).withMetadata({ orientation: 6 })
        .withXmp(THEIRS).toFormat(format).toBuffer())
      expect((await sharp(bytes).metadata()).orientation).toBe(6)
      const labelled = await labelAiImage({ bytes, contentType }, 'api.example.test', nodeDrawAiMark)

      const metadata = await sharp(labelled.bytes).metadata()
      expect([metadata.width, metadata.height, metadata.orientation ?? 1]).toEqual([480, 640, 1])
      expect(metadata.exif!.toString('latin1')).toContain('their artist')
      expect(metadata.xmpAsString).toContain('their-own-word')
      expect(metadata.xmpAsString!.match(/<TC260:AIGC>/g)).toHaveLength(1)
      // The model's record of the making stays; this service is named as the one passing it on.
      expect(aigc(metadata.xmpAsString!)).toMatchObject({ ContentProducer: 'model-vendor', ProduceID: 'theirs-1', ContentPropagator: 'api.example.test' })
      // Decodes whole, mark in the corner of the upright picture.
      const box = await changed(labelled.bytes)
      expect(box.left).toBeGreaterThan(480 / 2)
      expect(box.top).toBeGreaterThan(640 / 2)
    })
  }

  test('a PNG keeps the text chunks it came with', async () => {
    const plain = await flat(320, 320).png().toBuffer()
    const body = Buffer.from('tEXtparameters\0their prompt', 'latin1')
    const length = Buffer.alloc(4), check = Buffer.alloc(4)
    length.writeUInt32BE(body.length - 4)
    check.writeUInt32BE(crc32(body))
    // After the signature and IHDR.
    const bytes = new Uint8Array(Buffer.concat([plain.subarray(0, 33), length, body, check, plain.subarray(33)]))
    const labelled = await labelAiImage({ bytes, contentType: 'image/png' }, 'api.example.test', nodeDrawAiMark)
    expect(Buffer.from(labelled.bytes).toString('latin1')).toContain('parameters\0their prompt')
    await expect(sharp(labelled.bytes).raw().toBuffer()).resolves.toBeDefined()
  })
})
