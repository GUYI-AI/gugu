import { expect, it } from 'vitest'
import manifest from './fluent-assets/manifest.json'
import { fluentEmojiAsset } from './fluent-emoji-assets'

it('ships exactly sixty unique single Unicode graphemes with separate still and animated asset URLs', () => {
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  expect(manifest.version).toBe(1)
  expect(manifest.entries).toHaveLength(60)
  expect(new Set(manifest.entries.map(({ unicode }) => unicode)).size).toBe(60)
  for (const { unicode, key } of manifest.entries) {
    expect([...segmenter.segment(unicode)].map(({ segment }) => segment)).toEqual([unicode])
    expect(Array.from(unicode, (scalar) => scalar.codePointAt(0)!.toString(16)).join('-')).toBe(key)
    const asset = fluentEmojiAsset(unicode)
    expect(asset?.still).toMatch(/\.static\.webp/)
    expect(asset?.animated).toMatch(/\.animated\.webp/)
    expect(asset?.still).not.toMatch(/^data:/)
    expect(asset?.animated).not.toMatch(/^data:/)
  }
})

it('does not reinterpret a different presentation sequence, text, or an assetless emoji', () => {
  for (const value of ['🫣', '😑', '🫡', '🪖', '🌹', '❤', '✌', '👍🏻', '👍👍', '👍 ', ' hi 👍'])
    expect(fluentEmojiAsset(value)).toBeUndefined()
  expect(fluentEmojiAsset('❤️')).toBeDefined()
  expect(fluentEmojiAsset('✌️')).toBeDefined()
})
