import { useLayoutEffect, useRef } from 'react'
import type { MessageItem } from '@gugu/core/shared/types/chat'

/** @@@fitted-width - written over the bubble's own `width` (messageBubbleStyle) as the size itself, ❌ a variable that `width`
 * reads: the browser styles everything in an element again when a variable on it changes. */
const FITTED_WIDTH = 'inline-size'

function textRight(root: Element, left: number) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  let right = 0
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent?.trim()) continue
    range.selectNodeContents(node)
    for (const rect of range.getClientRects()) right = Math.max(right, rect.right - left)
  }
  return right
}

function tailRight(body: Element, box: DOMRect, scale: number) {
  const blocks = body.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6')
  const last = blocks.item(blocks.length - 1)
  if (!last) return 0
  // The real CSS ::after includes the time/reply spacer; its computed width is a used pixel width.
  const tail = parseFloat(getComputedStyle(last, '::after').width)
  if (!Number.isFinite(tail)) return 0
  const range = document.createRange()
  range.selectNodeContents(last)
  const rect = [...range.getClientRects()].at(-1)
  if (!rect) return tail
  const right = (rect.right - box.left) / scale + tail
  return right <= box.width / scale ? right : tail
}

/** A bubble's width as laid out, and the one that fits its lines; its text's height and how much it is drawn scaled. */
interface Fit { bubble: HTMLElement; body: HTMLElement; width: number; fitted: number; height: number; scale: number }

function readFit(bubble: HTMLElement): Fit | null {
  const body = bubble.querySelector<HTMLElement>('.gg-md')
  if (!body || body.querySelector('table, pre, img, video, .katex-display, iframe')) return null
  const drawn = bubble.getBoundingClientRect().width
  const box = body.getBoundingClientRect()
  // @@@fitted-in-its-own-pixels - rects are as drawn, the width is written as laid out: a conversation drawn back under a
  // topic's drawer is smaller on the screen than it is (PhoneChatLayers).
  const own = drawn / parseFloat(getComputedStyle(bubble).width), scale = Math.abs(own - 1) < 1e-4 ? 1 : own
  const width = drawn / scale, height = box.height / scale
  if (!(width > 44) || height <= parseFloat(getComputedStyle(body).lineHeight) + 0.25) return null
  const sender = bubble.querySelector('.msg-sender-name')
  const longest = Math.max(textRight(body, box.left) / scale, sender ? textRight(sender, box.left) / scale : 0, tailRight(body, box, scale))
  const room = box.width / scale
  // Start at the longest ORIGINAL rendered line. A same-height binary search can move words to another line.
  const fitted = !longest || longest >= room - 0.25 ? width : Math.min(width, Math.ceil((longest + width - room) * 64) / 64)
  return { bubble, body, width, fitted, height, scale }
}

/** @@@fit-together - all of them are read, then all written: one by one, each had the browser lay the page out again. */
function fitTextBubbles(bubbles: HTMLElement[]) {
  for (const bubble of bubbles) bubble.style.removeProperty(FITTED_WIDTH)
  const fits: Fit[] = []
  for (const bubble of bubbles) { const fit = readFit(bubble); if (fit) fits.push(fit) }
  const write = (fit: Fit) => fit.bubble.style.setProperty(FITTED_WIDTH, `${fit.fitted}px`)
  fits.forEach(write)
  // One whose lines broke elsewhere is let out a 64th of a pixel at a time, and is as wide as it was if that does not help.
  let broken = fits
  for (let step = 0; ; step++) {
    broken = broken.filter((fit) => fit.fitted < fit.width && fit.body.getBoundingClientRect().height / fit.scale > fit.height + 0.25)
    if (!broken.length) return
    for (const fit of broken) { fit.fitted = step < 64 ? Math.min(fit.width, fit.fitted + 1 / 64) : fit.width; write(fit) }
  }
}

/** The bubbles to fit in the next frame, each with what to note when it is: before anything is written, as a read. */
const waiting = new Map<HTMLElement, () => void>()
let frame = 0
function fitNextFrame(bubble: HTMLElement, note: () => void) {
  waiting.set(bubble, note)
  frame ||= requestAnimationFrame(() => {
    frame = 0
    const due = new Map(waiting)
    waiting.clear()
    for (const note of due.values()) note()
    fitTextBubbles([...due.keys()])
  })
}

/** Fit rendered lines, not a text approximation; resizing the output itself cannot trigger a remeasurement loop. */
export function usePhoneTextBubble(compactMobile: boolean, { content, content_type, unreadable, retracted_at }: MessageItem) {
  const bubbleRef = useRef<HTMLDivElement>(null)
  const fitPhoneText = compactMobile && content_type === 'text' && !unreadable && !retracted_at
  useLayoutEffect(() => {
    const bubble = bubbleRef.current
    const column = bubble?.closest('[data-message-bubble-column]')
    if (!fitPhoneText || !bubble || !column) return
    const room = () => getComputedStyle(column).width
    let fittedIn: string | null = null, told = false
    const measure = () => fitNextFrame(bubble, () => { fittedIn = room() })
    const resize = new ResizeObserver(() => {
      // It is told once for having begun to look: the bubble has just been fitted in that same room.
      const first = !told
      told = true
      if (!first || fittedIn !== room()) measure()
    })
    const mutation = new MutationObserver(measure)
    resize.observe(column)
    mutation.observe(bubble, { childList: true, subtree: true, characterData: true })
    document.fonts?.addEventListener?.('loadingdone', measure)
    measure()
    return () => {
      waiting.delete(bubble)
      resize.disconnect()
      mutation.disconnect()
      document.fonts?.removeEventListener?.('loadingdone', measure)
      bubble.style.removeProperty(FITTED_WIDTH)
    }
  }, [fitPhoneText, content])
  return { bubbleRef, fitPhoneText }
}
