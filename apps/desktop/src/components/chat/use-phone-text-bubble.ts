import { useLayoutEffect, useRef } from 'react'
import type { MessageItem } from '@gugu/core/shared/types/chat'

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

function tailRight(body: Element, left: number) {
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
  const right = rect.right - left + tail
  return right <= body.getBoundingClientRect().width ? right : tail
}

function fitTextBubble(bubble: HTMLElement) {
  const body = bubble.querySelector<HTMLElement>('.gg-md')
  bubble.style.removeProperty('--gg-phone-fitted-width')
  if (!body || body.querySelector('table, pre, img, video, .katex-display, iframe')) return
  const width = bubble.getBoundingClientRect().width
  const box = body.getBoundingClientRect()
  if (width <= 44 || box.height <= parseFloat(getComputedStyle(body).lineHeight)) return
  const sender = bubble.querySelector('.msg-sender-name')
  const longest = Math.max(textRight(body, box.left), sender ? textRight(sender, box.left) : 0, tailRight(body, box.left))
  if (!longest || longest >= box.width - 0.25) {
    bubble.style.setProperty('--gg-phone-fitted-width', `${width}px`)
    return
  }
  // Start at the longest ORIGINAL rendered line. A same-height binary search can move words to another line.
  let fitted = Math.min(width, Math.ceil((longest + width - box.width) * 64) / 64)
  bubble.style.setProperty('--gg-phone-fitted-width', `${fitted}px`)
  for (let step = 0; step < 64 && fitted < width && body.getBoundingClientRect().height > box.height + 0.25; step++) {
    fitted = Math.min(width, fitted + 1 / 64)
    bubble.style.setProperty('--gg-phone-fitted-width', `${fitted}px`)
  }
  if (body.getBoundingClientRect().height > box.height + 0.25) bubble.style.setProperty('--gg-phone-fitted-width', `${width}px`)
}

/** Fit rendered lines, not a text approximation; resizing the output itself cannot trigger a remeasurement loop. */
export function usePhoneTextBubble(compactMobile: boolean, { content, content_type, unreadable, retracted_at }: MessageItem) {
  const bubbleRef = useRef<HTMLDivElement>(null)
  const fitPhoneText = compactMobile && content_type === 'text' && !unreadable && !retracted_at
  useLayoutEffect(() => {
    const bubble = bubbleRef.current
    const column = bubble?.closest('[data-message-bubble-column]')
    if (!fitPhoneText || !bubble || !column) return
    let frame = 0
    const measure = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => fitTextBubble(bubble))
    }
    const resize = new ResizeObserver(measure)
    const mutation = new MutationObserver(measure)
    resize.observe(column)
    mutation.observe(bubble, { childList: true, subtree: true, characterData: true })
    document.fonts?.addEventListener?.('loadingdone', measure)
    measure()
    return () => {
      cancelAnimationFrame(frame)
      resize.disconnect()
      mutation.disconnect()
      document.fonts?.removeEventListener?.('loadingdone', measure)
      bubble.style.removeProperty('--gg-phone-fitted-width')
    }
  }, [fitPhoneText, content])
  return { bubbleRef, fitPhoneText }
}
