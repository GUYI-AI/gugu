import rawManifest from './fluent-assets/manifest.json'

export type FluentEmojiAsset = Readonly<{
  still: string
  animated?: string
}>

declare const __GUGU_MARKET_URL__: string

type Entry = { unicode: string; key: string; animated?: string; en?: string; zh?: string }

// Stills ship with the app. Animations are 11 MB, so they stay on the download site, under the name in the manifest: it
// carries the hash of the bytes, so a published file never changes and every released app keeps finding its own.
// `fluent-assets/animated` holds the published files; upload a new one before a build that names it is released.
// Assigning the animated URL to a visible image is the only operation that fetches its bytes.
const animations = __GUGU_MARKET_URL__ + 'emoji/'
const files = import.meta.glob('./fluent-assets/*.static.webp', {
  query: '?url&no-inline', import: 'default', eager: true,
})
const byUnicode = new Map<string, FluentEmojiAsset>()
let longestSequence = 0
const entries: readonly Entry[] = rawManifest.entries as readonly Entry[]
for (const { unicode, key, animated } of entries) {
  const still = files['./fluent-assets/' + key + '.static.webp']
  if (!still) continue
  byUnicode.set(unicode, animated ? { still, animated: animations + animated } : { still })
  longestSequence = Math.max(longestSequence, unicode.length)
}

/** Exact presentation sequence only: no substitutions or normalization of stored Unicode. */
export function fluentEmojiAsset(unicode: string | null | undefined): FluentEmojiAsset | undefined {
  return unicode && unicode.length <= longestSequence ? byUnicode.get(unicode) : undefined
}

/** The picker can discover the shipped glyphs without adding another inventory. */
export const fluentEmojiCatalog = entries.filter(({ unicode }) => byUnicode.has(unicode))
  .map(({ unicode, en, zh }) => ({ unicode, en, zh }))
