import manifest from './fluent-assets/manifest.json'

export type FluentEmojiAsset = Readonly<{
  still: string
  animated: string
}>

// Asset URLs are hashed during the build, but neither image is inlined in the application bundle.
// Assigning the animated URL to a visible image is the only operation that fetches its bytes.
const files = import.meta.glob('./fluent-assets/*.webp', {
  query: '?url&no-inline', import: 'default', eager: true,
})
const byUnicode = new Map<string, FluentEmojiAsset>()
let longestSequence = 0
for (const { unicode, key } of manifest.entries) {
  const still = files[`./fluent-assets/${key}.static.webp`]
  const animated = files[`./fluent-assets/${key}.animated.webp`]
  if (still && animated) {
    byUnicode.set(unicode, { still, animated })
    longestSequence = Math.max(longestSequence, unicode.length)
  }
}

/** Exact presentation sequence only: no substitutions or normalization of stored Unicode. */
export function fluentEmojiAsset(unicode: string | null | undefined): FluentEmojiAsset | undefined {
  return unicode && unicode.length <= longestSequence ? byUnicode.get(unicode) : undefined
}
