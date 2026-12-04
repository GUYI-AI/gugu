import { useLayoutEffect, useState } from 'react'
import { isElementVisible } from '@/lib/elementVisibility'

// The phone bar's actual box includes its token height, lower gap and safe area.
const ANCHORS = '[data-slot="composer"], [data-phone-shell] [data-phone-tabbar]'
// Product spacing: the notice stack ends 8px above every visible composer or phone bar.
const COMPOSER_GAP = 8
// One notice of the strip (Sonner's own mark).
const NOTICE = '[data-sonner-toast]'
// The persistent card (NoticeDeck), and how long a composer's width stays put before the card follows it.
const DECK = '[data-testid="notice-deck"]'
const WIDTH_SETTLE_MS = 120

/**
 * Where notices sit, from the composer they belong with: `bottom` = the strip's gap from the viewport bottom, `center` = the
 * x it is centred on; `right` = the composer's gap from the viewport's right edge and `width` = its width — the persistent
 * card's right edge and its widest (NoticeDeck): it stays over the conversation, ❌ over a panel beside it.
 */
type NoticeAnchor = { bottom: number; center: number; right: number; width: number }

/** One rule (desktop and phone): the strip is centred on the composer (or phone bar) it sits 8px above. */
function readNoticeComposerAnchor(anchors: Iterable<Element> = document.querySelectorAll(ANCHORS)): NoticeAnchor | undefined {
  let top = window.innerHeight
  let center: number | undefined
  let box: DOMRect | undefined
  for (const composer of anchors) {
    // Retained task/chat surfaces keep their layout while content-visibility hides them.
    if (!isElementVisible(composer, { opacity: true })) continue
    const rect = composer.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0 || rect.right <= 0 || rect.left >= window.innerWidth || rect.bottom <= 0 || rect.top >= window.innerHeight) continue
    if (center !== undefined && rect.top >= top) continue
    top = rect.top
    center = Math.round(rect.left + rect.width / 2)
    box = rect
  }
  return center === undefined || !box ? undefined : {
    bottom: window.innerHeight - top + COMPOSER_GAP, center,
    right: Math.round(window.innerWidth - box.right), width: Math.round(box.width),
  }
}

// Inline style only matters here when it hides or shows a box in place (a retained surface: content-visibility,
// lib/retainedSurface.ts); no ResizeObserver entry reports that. Size, position and transform writes (a sidebar fold, every
// frame) are not compared: the observers above read them after layout.
const hidingStyle = (style: string | null) => style?.match(/(?:content-)?visibility\s*:[^;]*/g)?.join(';') ?? ''
const showsOrHides = (record: MutationRecord) => hidingStyle(record.oldValue) !== hidingStyle((record.target as Element).getAttribute('style'))

/** The single outlet follows actual composer/navigation geometry, including retained/split surfaces. */
export function useNoticeComposerAnchor(active: boolean): NoticeAnchor | undefined {
  const [anchor, setAnchor] = useState<NoticeAnchor>()
  useLayoutEffect(() => {
    if (!active) return
    let frame = 0
    const observed = new Set<Element>()
    let anchors: Element[] = []
    // @@@anchor-scan - the document is searched for anchors only when the DOM may have added, removed, shown or hidden one
    // (the mutation filter below). A resize or scroll re-reads the anchors already found: ❌ a whole-document query there. A
    // fold resizes the page every frame, and that query grew with every mounted message row (~116k nodes at 120 rows).
    const read = () => {
      const value = readNoticeComposerAnchor(anchors)
      setAnchor((previous) => previous?.bottom === value?.bottom && previous?.center === value?.center
        && previous?.right === value?.right && previous?.width === value?.width ? previous : value)
    }
    // Only a height can move the composer's top: a pane narrowing or widening (every frame of a panel's move) is no reason
    // to read, ❌ a forced layout per frame. A box that rewraps changes its own height, and is observed too. The centre does
    // move with a pane's width: it is read again when a notice appears (below), so a strip is never drawn on a stale centre.
    // A composer's own width does move the persistent card (it keeps to the conversation's column, NoticeDeck): read once the
    // width has settled (a panel opening or closing, a window resize), and only while a card is up — ❌ a read per frame.
    const heights = new WeakMap<Element, number>()
    const widths = new WeakMap<Element, number>()
    let settle = 0
    const resize = new ResizeObserver((entries) => {
      let moved = false
      let widened = false
      for (const { target, contentRect } of entries) {
        if (heights.get(target) !== contentRect.height) moved = true
        heights.set(target, contentRect.height)
        if (anchors.includes(target) && widths.has(target) && widths.get(target) !== contentRect.width) widened = true
        widths.set(target, contentRect.width)
      }
      if (moved) read()
      else if (widened && document.querySelector(DECK)) {
        window.clearTimeout(settle)
        settle = window.setTimeout(read, WIDTH_SETTLE_MS)
      }
    })
    const scan = () => {
      anchors = [...document.querySelectorAll(ANCHORS)]
      const next = new Set<Element>()
      // A parent can move the composer without changing its own size (pane/layout changes).
      for (const composer of anchors) for (let element: Element | null = composer; element; element = element.parentElement) next.add(element)
      for (const element of observed) if (!next.has(element)) { resize.unobserve(element); observed.delete(element) }
      for (const element of next) if (!observed.has(element)) { resize.observe(element); observed.add(element) }
      read()
    }
    let rescan = false
    const schedule = (again: boolean) => { rescan ||= again; if (!frame) frame = requestAnimationFrame(() => { frame = 0; const scanNow = rescan; rescan = false; if (scanNow) scan(); else read() }) }
    const reread = () => schedule(false)
    const contains = (node: EventTarget | null, selector: string) => node instanceof Element && (node.matches(selector) || node.querySelector(selector) !== null)
    // A scroll moves the composer only if the box scrolled holds it (❌ the transcript beside it, which scrolls as it rewraps).
    const scrolled = (event: Event) => { if (event.target === document || contains(event.target, ANCHORS)) reread() }
    const mutations = new MutationObserver((records) => {
      // Streaming transcript rows and Sonner's own style updates do not change the anchor.
      if (records.some((record) => record.type === 'attributes'
        ? (record.attributeName !== 'style' || showsOrHides(record)) && contains(record.target, ANCHORS)
        : [...record.addedNodes, ...record.removedNodes].some(node => contains(node, ANCHORS)))) schedule(true)
      // A notice or the card appearing reads where it sits now: the composer may have moved sideways since the last read.
      else if (records.some((record) => [...record.addedNodes].some(node => contains(node, NOTICE) || contains(node, DECK)))) read()
    })
    mutations.observe(document.body, { childList: true, subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['class', 'style', 'hidden', 'data-state'] })
    window.addEventListener('resize', reread)
    document.addEventListener('scroll', scrolled, true)
    scan()
    return () => {
      if (frame) cancelAnimationFrame(frame)
      window.clearTimeout(settle)
      resize.disconnect()
      mutations.disconnect()
      window.removeEventListener('resize', reread)
      document.removeEventListener('scroll', scrolled, true)
    }
  }, [active])
  return anchor
}
