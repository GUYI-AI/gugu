import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { reactionLabel } from '@gugu/core/shared/ui/reactionCatalog'
import manifest from './fluent-assets/manifest.json'
import { fluentEmojiAsset, fluentEmojiCatalog } from './fluent-emoji-assets'

declare const __GUGU_MARKET_URL__: string

type Entry = { unicode: string; key: string; animated?: string; en?: string; zh?: string }
const entries = manifest.entries as readonly Entry[]

it('ships a single catalog of 103 unique exact Unicode graphemes, all with stills', () => {
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  expect(manifest.version).toBe(1)
  expect(entries).toHaveLength(103)
  expect(fluentEmojiCatalog).toHaveLength(entries.length)
  expect(new Set(entries.map(({ unicode }) => unicode)).size).toBe(entries.length)
  for (const { unicode, key, en, zh } of entries) {
    expect([...segmenter.segment(unicode)].map(({ segment }) => segment)).toEqual([unicode])
    expect(Array.from(unicode, (scalar) => scalar.codePointAt(0)!.toString(16)).join('-')).toBe(key)
    expect(unicode).toMatch(/\p{Extended_Pictographic}/u)
    expect(en ?? reactionLabel(unicode, 'en')).toBeTruthy()
    expect(zh ?? reactionLabel(unicode, 'zh')).toBeTruthy()
    expect(fluentEmojiAsset(unicode)?.still).toMatch(/\.static\.webp/)
    expect(fluentEmojiAsset(unicode)?.still).not.toMatch(/^data:/)
  }
})

it('points animations at the download site, never at a file in the package', () => {
  expect(entries.filter(({ animated }) => !animated)).toHaveLength(12)
  for (const { unicode, animated } of entries)
    expect(fluentEmojiAsset(unicode)?.animated).toBe(animated && __GUGU_MARKET_URL__ + 'emoji/' + animated)
})

it('names every published animation by the hash of its bytes', () => {
  const directory = fileURLToPath(new URL('./fluent-assets/animated/', import.meta.url))
  const named = entries.flatMap(({ key, animated }) => animated ? [{ key, animated }] : [])
  expect(readdirSync(directory).sort()).toEqual(named.map(({ animated }) => animated).sort())
  for (const { key, animated } of named)
    expect(animated).toBe(key + '.' + createHash('sha256').update(readFileSync(directory + animated)).digest('hex').slice(0, 16) + '.webp')
})

it('does not reinterpret a different presentation sequence, text, or an assetless emoji', () => {
  for (const value of ['🧙', '❤', '✌', '👍🏻', '👍👍', '👍 ', ' hi 👍'])
    expect(fluentEmojiAsset(value)).toBeUndefined()
  expect(fluentEmojiAsset('❤️')).toBeDefined()
  expect(fluentEmojiAsset('✌️')).toBeDefined()
  expect(fluentEmojiAsset('🥲')?.animated).toBeDefined()
  expect(fluentEmojiAsset('⏳')?.animated).toBeDefined()
  expect(fluentEmojiAsset('❓')).toMatchObject({ still: expect.stringContaining('.static.webp') })
  expect(fluentEmojiAsset('❓')?.animated).toBeUndefined()
})
