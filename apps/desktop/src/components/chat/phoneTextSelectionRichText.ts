import { insertNativeListMarkers, type NativeRichColor, type NativeRichParagraph, type NativeRichRun, type NativeRichText } from '@/platform/nativeRichText'
import type { PhoneTextSelectionSource } from './phoneTextSelectionSource'
import { createPhoneTextSelectionColorReader } from './phoneTextSelectionColor'

const EXCLUDED = 'button,svg,script,style,img,video,audio,iframe,object,embed,link,[aria-hidden="true"]'
const PARAGRAPH = 'p,h1,h2,h3,h4,h5,h6,pre,li'
const px = (value: string) => Number.parseFloat(value) || 0

/** The block a text belongs to. A table row is one: its cells share a line, a tab between them. */
function paragraphOwner(element: HTMLElement, root: HTMLElement): HTMLElement {
  const row = element.closest('tr')
  if (row && root.contains(row)) return row
  for (let parent: HTMLElement | null = element; parent && parent !== root; parent = parent.parentElement) {
    if (parent.matches(PARAGRAPH) || /^(block|flex|grid|table|list-item)$/.test(getComputedStyle(parent).display)) return parent
  }
  return root
}

function listMarker(item: HTMLLIElement): string {
  const parent = item.parentElement
  if (parent?.tagName !== 'OL') return '•'
  const list = parent as HTMLOListElement
  const siblings = [...parent.children].filter(element => element.tagName === 'LI')
  const first = list.hasAttribute('start') ? list.start : list.reversed ? siblings.length : 1
  const index = siblings.indexOf(item)
  return `${item.hasAttribute('value') ? item.value : first + index * (list.reversed ? -1 : 1)}.`
}

/** Where an element's lines stand on the page. Read from elements, not text: the browser answers for them also where content-visibility skips the text. */
function contentBox(element: HTMLElement): { left: number; top: number; bottom: number } {
  const style = getComputedStyle(element)
  const bounds = element.getBoundingClientRect()
  return { left: bounds.left + px(style.borderLeftWidth) + px(style.paddingLeft), top: bounds.top + px(style.borderTopWidth) + px(style.paddingTop),
    bottom: bounds.bottom - px(style.borderBottomWidth) - px(style.paddingBottom) }
}

function cellTextHeight(cell: HTMLElement): number {
  const range = cell.ownerDocument.createRange()
  range.selectNodeContents(cell)
  return range.getBoundingClientRect().height
}

function backgroundWithin(element: HTMLElement, root: HTMLElement, color: (value: string) => NativeRichColor): NativeRichColor {
  let background = color(getComputedStyle(element).backgroundColor)
  for (let parent = element.parentElement; background.alpha === 0 && parent && parent !== root; parent = parent.parentElement) background = color(getComputedStyle(parent).backgroundColor)
  return background
}

/**
 * Keep the exact captured text; styling ranges never reconstruct or omit message content. Positions are read from the
 * message itself, where its bubble styles it, and each paragraph says where it begins: one the native layout breaks into
 * fewer lines than the page does not move the ones after it, and one it breaks into more pushes them down, a gap apart.
 */
export function phoneTextSelectionRichText(source: PhoneTextSelectionSource): NativeRichText {
  const root = source.element
  const color = createPhoneTextSelectionColorReader(root.ownerDocument)
  const runs: NativeRichRun[] = []
  const paragraphs = new Map<HTMLElement, { start: number; end: number }>()
  let words: NativeRichRun | undefined
  const coverage = new Uint8Array(source.text.length)
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let cursor = 0
  textNodes: for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const element = node.parentElement
    if (!element || element.closest(EXCLUDED)) continue
    for (let parent: HTMLElement | null = element; parent && root.contains(parent); parent = parent.parentElement) {
      const style = getComputedStyle(parent)
      if (style.display === 'none' || style.visibility === 'hidden') continue textNodes
    }
    const style = getComputedStyle(element)
    const raw = node.textContent ?? ''
    const preserve = /pre|break-spaces/.test(style.whiteSpace)
    let value = preserve ? raw : raw.replace(/\s+/g, ' ').trim()
    if (!value) continue
    if (style.textTransform === 'uppercase') value = value.toLocaleUpperCase()
    if (style.textTransform === 'lowercase') value = value.toLocaleLowerCase()
    let start = source.text.indexOf(value, cursor)
    if (start < 0) throw new Error('Native rich text does not match the visible message')
    let end = start + value.length
    if (!preserve && /^\s/.test(raw) && /^[ \t\u00a0]+$/.test(source.text.slice(cursor, start))) start = cursor
    if (!preserve && /\s$/.test(raw) && source.text[end] === ' ') end++
    cursor = end
    coverage.fill(1, start, end)
    // Block backgrounds are drawn once by the native layout; only inline code needs a run background.
    const background = element !== root && element.closest('code') && !element.closest('pre') && backgroundWithin(element, root, color)
    const link = element.closest('a')
    const run: NativeRichRun = { start, end, fontSize: px(style.fontSize), weight: style.fontWeight === 'bold' ? 700 : px(style.fontWeight) || 400,
      italic: /italic|oblique/.test(style.fontStyle), underline: style.textDecorationLine.includes('underline') || !!link && getComputedStyle(link).textDecorationLine.includes('underline'),
      monospace: /mono|menlo|consolas|courier/i.test(style.fontFamily), color: color(style.color),
    }
    // A break or tab between words is as tall as the words before it.
    if (words && words.end < start) runs.push({ ...words, start: words.end, end: start, underline: false })
    words = run
    runs.push({ ...run, ...(background && background.alpha > 0 ? { background } : {}) })
    const owner = paragraphOwner(element, root)
    const previous = paragraphs.get(owner)
    paragraphs.set(owner, { start: previous?.start ?? start, end })
  }
  for (let index = 0; index < source.text.length; index++) {
    if (!coverage[index] && !/\s/.test(source.text[index])) throw new Error('Native rich text omitted visible content')
  }
  const rootBounds = root.getBoundingClientRect()
  const marked = new Set<Element>()
  const entries = [...paragraphs].sort((a, b) => a[1].start - b[1].start).map(([element, range]) => (
    { element, ...range, ...contentBox(element instanceof HTMLTableRowElement ? element.cells[0] : element) }))
  const result: NativeRichParagraph[] = entries.map(({ element, start, end, left, top }, index) => {
    const style = getComputedStyle(element)
    const indent = Math.max(0, left - rootBounds.left)
    const paragraph = { start, end, lineHeight: px(style.lineHeight) || px(style.fontSize) * 1.2, top: Math.max(0, top - rootBounds.top),
      gap: index ? Math.max(0, top - entries[index - 1].bottom) : 0, indent, firstLineIndent: indent }
    if (element instanceof HTMLTableRowElement) {
      const cells = [...element.cells].map(cell => ({ left: Math.max(0, contentBox(cell).left - rootBounds.left), height: cellTextHeight(cell) }))
      // The line goes on under the cell that has the most of it.
      const longest = cells.reduce((a, b) => b.height > a.height ? b : a)
      return { ...paragraph, indent: longest.left, tabs: cells.slice(1).map(cell => cell.left).filter(left => left < rootBounds.width) }
    }
    const list = element.closest('li') as HTMLLIElement | null
    if (!list || marked.has(list)) return paragraph
    marked.add(list)
    const marker = listMarker(list)
    const markerStyle = getComputedStyle(list, '::marker')
    const fontSize = px(markerStyle.fontSize) || px(style.fontSize)
    const measure = root.ownerDocument.createElement('canvas').getContext('2d')!
    measure.font = `${fontSize}px ${style.fontFamily}`
    return { ...paragraph, firstLineIndent: Math.max(0, indent - measure.measureText(`${marker} `).width), tabs: [indent], marker, markerStyle: {
        fontSize,
        weight: px(markerStyle.fontWeight) || 400,
        italic: /italic|oblique/.test(markerStyle.fontStyle),
        monospace: /mono|menlo|consolas|courier/i.test(markerStyle.fontFamily),
        color: color(markerStyle.color),
    } }
  })
  // Copied blank lines take the space up to the paragraph after them and have next to no height of their own.
  for (let index = 0; index < entries.length - 1; index++) {
    const previousEnd = entries[index].end
    const start = previousEnd + (source.text[previousEnd - 1] === '\n' ? 0 : 1)
    const end = entries[index + 1].start
    if (start < end && /^\n+$/.test(source.text.slice(start, end))) {
      const next = result[index + 1]
      const height = (end - start) * 0.5
      result.push({ start, end, lineHeight: 0.5, top: Math.max(0, next.top - height), gap: Math.max(0, next.gap - height), indent: 0, firstLineIndent: 0 })
      next.gap = 0
    }
  }
  const codeContainers = new Map<HTMLElement, { start: number; end: number; top: number; bottom: number }>()
  for (const { element, start, end, top, bottom } of entries) {
    const container = element.closest<HTMLElement>('.gg-md-code') ?? element.closest<HTMLElement>('pre')
    if (!container) continue
    const old = codeContainers.get(container)
    codeContainers.set(container, { start: old?.start ?? start, end, top: old?.top ?? top, bottom })
  }
  const blocks = [...codeContainers].map(([element, { start, end, top, bottom }]) => {
    const bounds = element.getBoundingClientRect()
    return { start, end, background: backgroundWithin(element, root, color), insetLeft: Math.max(0, bounds.left - rootBounds.left), insetRight: Math.max(0, rootBounds.right - bounds.right),
      paddingTop: Math.max(0, top - bounds.top), paddingBottom: Math.max(0, bounds.bottom - bottom), radius: px(getComputedStyle(element).borderTopLeftRadius) }
  })
  return insertNativeListMarkers({ text: source.text, start: source.start, end: source.end, runs, paragraphs: result, blocks })
}
