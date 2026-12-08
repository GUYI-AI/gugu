import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_STICKERS, DEFAULT_STICKER_CREDIT, defaultStickerFile } from '@gugu/core/shared/ui/defaultStickerPack'
import { reactionLabel } from '@gugu/core/shared/ui/reactionCatalog'

// SHA-256 of the original v14.0.2 PNGs, not of a screenshot or re-encoded bitmap.
const originals: Record<string, [string, string]> = {
  'on-it': ['1f440', '487739c941203283fc25b1bac02b4b8f3d59672e3dec2154f575060206bbb86a'],
  'like': ['1f44d', '42b43325b3edacba2a0e72b742bdc6fc5e4bc2ad38adca271fcc6d8353639887'],
  'celebrate': ['1f389', '7289a4aa98f9a81a1108f98abfcebd214dab96df64c8ea67ed6e83116a8e4ce8'],
  'thinking': ['1f914', '5116f7d07677f06785887c0af23c189b541a306d6b792d605ffaf3ed9f0e912d'],
  'thanks': ['1f64f', '697cae8fe5f354b203da580b96c35e11316f327d8beeeb7ee5fdc5322e67f9f4'],
  'love': ['2764', '68da7c6dc7d9c0456174f2575abe8f8abd52cde7a4017700579519173a8a4a34'],
  'laugh': ['1f602', 'c252a58367211c11d839155e50dc5e98551826c64b8d2e8d6267124c054ceae0'],
  'launch': ['1f680', 'a4d8b439357e38510505048dfc85c54c9cbb08c04ef4d9d4bacd03572a17c9a5'],
}
const signature = Buffer.from('89504e470d0a1a0a', 'hex')

describe('offline default sticker pack', () => {
  it('offers distinct, localized expressions with the same names humans and agents read', () => {
    expect(DEFAULT_STICKERS.map(entry => entry.id).sort()).toEqual(Object.keys(originals).sort())
    expect(new Set(DEFAULT_STICKERS.map(entry => entry.emoji)).size).toBe(DEFAULT_STICKERS.length)
    for (const entry of DEFAULT_STICKERS) {
      expect(entry.zh).toBe(reactionLabel(entry.emoji, 'zh-CN'))
      expect(entry.en).toBe(reactionLabel(entry.emoji, 'en-US'))
    }
  })

  it('sends the local preview bytes, with credit that stays with the image and original pixels intact', async () => {
    const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected network access'))
    try {
      let bytes = 0
      for (const entry of DEFAULT_STICKERS) {
        const file = await defaultStickerFile(entry.id)
        expect(file.name).toBe(`twemoji-${entry.id}.png`)
        expect(file.type).toBe('image/png')
        const png = Buffer.from(await file.arrayBuffer())
        bytes += png.length
        expect(entry.src).toBe(`data:image/png;base64,${png.toString('base64')}`)
        expect(png.subarray(0, 8)).toEqual(signature)
        expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([72, 72])
        const [codepoint, originalHash] = originals[entry.id]
        let creditChunks = 0
        const original = [signature]
        for (let offset = 8; offset < png.length;) {
          const size = png.readUInt32BE(offset)
          const end = offset + size + 12
          expect(end).toBeLessThanOrEqual(png.length)
          const type = png.toString('ascii', offset + 4, offset + 8)
          const value = png.toString('latin1', offset + 8, end - 4)
          if (type === 'tEXt' && value.startsWith('Copyright\0Twemoji;')) {
            creditChunks++
            expect(value).toContain('Twitter, Inc. and other contributors')
            expect(value).toContain(DEFAULT_STICKER_CREDIT.licenseUrl)
            expect(value).toContain(`/assets/72x72/${codepoint}.png`)
          } else {
            original.push(png.subarray(offset, end))
          }
          offset = end
        }
        expect(creditChunks).toBe(1)
        expect(createHash('sha256').update(Buffer.concat(original)).digest('hex')).toBe(originalHash)
      }
      expect(bytes).toBeLessThanOrEqual(12 * 1024)
      await expect(defaultStickerFile('not-in-the-pack')).rejects.toThrow('Unknown default sticker')
      expect(network).not.toHaveBeenCalled()
    } finally {
      network.mockRestore()
    }
  })
})
