import { fluentEmojiAsset, type FluentEmojiAsset } from '@gugu/session-chat-ui/fluent-emoji-assets'
import { graphemes } from '@shared/core/search'
import type { ElementContent, Root } from 'hast'

type FluentTextRun = { text: string; asset?: FluentEmojiAsset }

/** URLs that Markdown did not promote to links are also literal, e.g. FTP URLs around an issue. */
const bareUrl = /\b(?:[a-z][a-z0-9+.-]*:\/\/|www\.)[^\s<>]+/giu
const pictograph = /\p{Extended_Pictographic}/u
export const mayContainFluentEmoji = (text: string) => pictograph.test(text)

export function splitFluentText(text: string): FluentTextRun[] | undefined {
  if (!mayContainFluentEmoji(text)) return
  const urls = text.matchAll(bareUrl)
  let url = urls.next().value
  let cursor = 0
  let runs: FluentTextRun[] | undefined
  for (const { index, segment } of graphemes.segment(text)) {
    while (url && index >= url.index + url[0].length) url = urls.next().value
    if (url && index >= url.index) continue
    const asset = fluentEmojiAsset(segment)
    if (!asset) continue
    runs ??= []
    if (cursor < index) runs.push({ text: text.slice(cursor, index) })
    runs.push({ text: segment, asset })
    cursor = index + segment.length
  }
  if (runs && cursor < text.length) runs.push({ text: text.slice(cursor) })
  return runs
}

export const FLUENT_INLINE = 'gg-fluent-emoji-inline'
const untouchedTags = new Set(['a', 'code', 'pre', 'img', 'math', 'kbd', 'samp', 'script', 'style', 'textarea'])

function decoration({ text, asset }: FluentTextRun): ElementContent {
  const unicode = { type: 'text', value: text } as const
  if (!asset) return unicode
  return { type: 'element', tagName: 'span', properties: { className: [FLUENT_INLINE] }, children: [
    { type: 'element', tagName: 'img', children: [],
      properties: { className: ['gg-fluent-emoji-image'], dataFluentStill: '', src: asset.still,
        alt: '', ariaHidden: 'true', draggable: 'false', loading: 'lazy', decoding: 'async' } },
    { type: 'element', tagName: 'span', properties: { dataFluentUnicode: '' }, children: [unicode] },
  ] }
}

function decorateNode(node: ElementContent): ElementContent[] {
  if (node.type === 'text') return splitFluentText(node.value)?.map(decoration) ?? [node]
  if (node.type === 'element' && !untouchedTags.has(node.tagName) && !node.properties.dataMention) {
    node.children = node.children.flatMap(decorateNode)
  }
  return [node]
}

/** The chat surface's sanitized Markdown: images are decorative and the original text owns layout and selection. */
export function rehypeFluentEmojiText() {
  return (root: Root) => { root.children = (root.children as ElementContent[]).flatMap(decorateNode) }
}

export function revealFluentStill({ target }: { target: EventTarget | null }): void {
  if (!(target instanceof HTMLImageElement) || !target.hasAttribute('data-fluent-still')) return
  target.setAttribute('data-ready', '')
}

// Markdown streaming replaces its descendants with new images. One that can already draw (its still decoded in this
// page) is shown before the frame is painted; any other keeps its character until its own load event.
export function revealDrawnStills(container: Element): void {
  for (const image of container.querySelectorAll<HTMLImageElement>('img[data-fluent-still]:not([data-ready])')) {
    if (image.complete && image.naturalWidth > 0) image.setAttribute('data-ready', '')
  }
}
