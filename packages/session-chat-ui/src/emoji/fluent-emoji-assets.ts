import rawManifest from './fluent-assets/manifest.json'

export type FluentEmojiAsset = Readonly<{
  still: string
  animated?: string
}>

type Entry = { unicode: string; key: string; animated?: false; en?: string; zh?: string }

// Asset URLs are hashed during the build, but neither image is inlined in the application bundle.
// Assigning the animated URL to a visible image is the only operation that fetches its bytes.
const files = import.meta.glob('./fluent-assets/*.webp', {
  query: '?url&no-inline', import: 'default', eager: true,
})
const byUnicode = new Map<string, FluentEmojiAsset>()
let longestSequence = 0
const entries: readonly Entry[] = rawManifest.entries as readonly Entry[]
for (const { unicode, key, animated } of entries) {
  const still = files['./fluent-assets/' + key + '.static.webp']
  if (!still) continue
  const motion = animated === false ? undefined : files['./fluent-assets/' + key + '.animated.webp']
  byUnicode.set(unicode, motion ? { still, animated: motion } : { still })
  longestSequence = Math.max(longestSequence, unicode.length)
}

/** Exact presentation sequence only: no substitutions or normalization of stored Unicode. */
export function fluentEmojiAsset(unicode: string | null | undefined): FluentEmojiAsset | undefined {
  return unicode && unicode.length <= longestSequence ? byUnicode.get(unicode) : undefined
}

/** The picker can discover the shipped glyphs without adding another inventory. */
export const fluentEmojiCatalog = entries.filter(({ unicode }) => byUnicode.has(unicode))
  .map(({ unicode, en, zh }) => ({ unicode, en, zh }))
