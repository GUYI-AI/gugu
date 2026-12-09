import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_STICKERS, DEFAULT_STICKER_CREDIT, defaultStickerFile } from '@gugu/core/shared/ui/defaultStickerPack'
import { searchBuiltInExpressions, searchComposerEmoji, stickerCatalogOutput } from '@gugu/core/shared/ui/stickerExpressions'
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
  'done': ['2705', 'e3cc2f7251c41ff1f4b2e07a3ccd074d21288160fbd9893f0f0e4fc62d2c63c5'],
  'hold': ['23f3', 'fb298386e8b444a844be97ab0d3cfd775a1d8bd3baaf7449d1c1ec5f37ee5771'],
  'ack': ['1f44c', '0b94da70454fffda13f6062f51a6c4772c8854be2a963da23b4298c5fb11ef56'],
  'question': ['2753', 'ac1daab1db4fbeec9105c359a5d58fb8519b27eb2fc8f6644ef97cf74bc2cdac'],
  'blocked': ['274c', '3dc3ebd43d1d85af678ac5a72b0305df7bcd20b621f95291d76b827f5e47d89f'],
  'smile': ['1f60a', '5dc76062acc5a80d95fdd823db908640d52dac05ad1a4899ab9e723bfa0bbbfb'],
  'happy': ['1f600', '9cfc5ad34e89b6eebddcd5ec715c224a86c99ea5b9fad999407dee7e32f681b6'],
  'adore': ['1f60d', 'ed402544b4e4f781f41f314388826889618fdb9972b28212dcdf91c76673ac0c'],
  'wink': ['1f609', 'f6b86554472159b74d0ab91b2cb3cd75cf361ccf96a141a4ebd3363c38e7f8eb'],
  'cool': ['1f60e', '0e96db4df869e8e4a38a76b7be66ebb1d80af768e193fcbb7e29abde3980af2a'],
  'surprise': ['1f62e', '0fc5cd0fa11b6a4acdc3a7bac6d3f6118169a00f26434a5143becef960b3010d'],
  'sad': ['1f622', '077de4b040aec6cc02d33b34881425cb6576e677da9dbaa6010706d4010b6e65'],
  'cry': ['1f62d', 'c22c89c24607d04f39094af2216b611d1d033055b31afafbc6a185990982b844'],
  'hilarious': ['1f923', '4a371ef1123fee52185f3098d3d3b65dc7f695fdd574ea977ea2afedff963ad5'],
  'phew': ['1f605', '723bceeff120314bc0b84d09adc1fa250a25361d04ff700964fdee58819b20cd'],
  'perfect': ['1f4af', '83eb1caeac0dcb2b8c60d92fd7aebf29aa61da109afb49bd5be294128e762da4'],
  'fire': ['1f525', 'b0f4c358afcce0ddcde029e72ea2d6054eece0ce5a34c9a7e0c5761ff4f33a25'],
  'applause': ['1f44f', '876e139116fc16aa3c4d125fc455be61e9c68bf474539ca822a2d2edee6a7459'],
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

  it('paginates public metadata without withholding the full local gallery', () => {
    expect(searchBuiltInExpressions()).toHaveLength(26)
    const first = stickerCatalogOutput({ limit: 20 })
    const next = stickerCatalogOutput({ offset: first.next_offset! })
    expect(first.items).toHaveLength(20)
    expect(next.items).toHaveLength(6)
    expect(next.next_offset).toBeNull()
    expect(new Set([...first.items, ...next.items].map(item => item.sticker_id)).size).toBe(26)
    expect(JSON.stringify(first)).not.toMatch(/(https|data:image|file_path)/)
    expect(stickerCatalogOutput({ query: '等待', mood: 'work' }).items.map(item => item.emoji)).toEqual(['⏳'])
  })

  it('keeps exact Agent catalog terms ahead of misleading substrings without changing the human sticker search', () => {
    const ids = (args?: Parameters<typeof stickerCatalogOutput>[0]) =>
      stickerCatalogOutput(args).items.map(item => item.sticker_id)
    expect(ids({ query: '通过' })).toEqual(['twemoji14-1:done'])
    expect(ids({ query: '不通过' })).toEqual(['twemoji14-1:blocked'])
    expect(ids({ query: '　ＰＡＳＳ ' })).toEqual(['twemoji14-1:done'])
    expect(ids({ query: '通过', mood: 'celebration' })).toEqual([])
    expect(ids({ query: 'ＯＫ', mood: 'mood' })).toEqual([])
    expect(searchBuiltInExpressions({ query: '通过' }).map(item => item.id)).toEqual(['done', 'blocked'])
    expect(searchBuiltInExpressions({ query: 'ok', mood: 'mood' }).map(item => item.id)).toEqual(['laugh'])
    expect(stickerCatalogOutput({ query: '　 ', limit: 2 })).toEqual(stickerCatalogOutput({ limit: 2 }))
    expect(stickerCatalogOutput({ query: 'question', limit: 1 })).toMatchObject({
      matching: 2, next_offset: 1, items: [{ sticker_id: 'twemoji14-1:thinking' }],
    })
    expect(stickerCatalogOutput({ query: 'question', limit: 1, offset: 1 })).toMatchObject({
      matching: 2, next_offset: null, items: [{ sticker_id: 'twemoji14-1:question' }],
    })
    expect(ids({ query: 'the build finally passed' })).toEqual([])
  })

  it('finds exact human Unicode aliases without changing ordinary names or widening mood', () => {
    expect(searchComposerEmoji('通过')).toEqual(['✅'])
    expect(searchComposerEmoji('不通过')).toEqual(['❌'])
    expect(searchComposerEmoji('松一口气')).toEqual(['😅'])
    expect(searchComposerEmoji('松一口气', 'work')).toEqual([])
    expect(searchComposerEmoji('　ＯＫ ')).toEqual(['👌'])
    expect(searchComposerEmoji('　ＯＫ ', 'mood')).toEqual([])
    expect(searchComposerEmoji('跑过')).toEqual([])
    expect(searchComposerEmoji('the build finally passed')).toEqual([])
    expect(searchComposerEmoji('✅')).toEqual(['✅'])
    expect(searchComposerEmoji('完成')).toEqual(['✅'])
    expect(searchComposerEmoji('phew')).toEqual(['😅'])
    expect(searchComposerEmoji('　 ')).toHaveLength(30)
  })

  it('decides between names and aliases within the currently visible Unicode set', () => {
    expect(searchComposerEmoji('喜欢')).toEqual(['😍'])
    expect(searchComposerEmoji('喜欢', undefined, new Set(['❤️']))).toEqual(['❤️'])
    expect(searchComposerEmoji('喜欢', undefined, new Set(['❤️', '😍']))).toEqual(['😍'])
    expect(searchComposerEmoji('喜欢', 'work', new Set(['❤️']))).toEqual([])
    expect(searchComposerEmoji('喜欢', undefined, new Set())).toEqual([])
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
      expect(bytes).toBeLessThanOrEqual(40 * 1024)
      await expect(defaultStickerFile('not-in-the-pack')).rejects.toThrow('Unknown default sticker')
      expect(network).not.toHaveBeenCalled()
    } finally {
      network.mockRestore()
    }
  })
})
