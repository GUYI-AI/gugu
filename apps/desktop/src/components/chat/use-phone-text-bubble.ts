import { useLayoutEffect, type RefObject } from 'react'

function fitTextBubble(bubble: HTMLElement) {
  const body = bubble.querySelector<HTMLElement>('.gg-md')
  bubble.style.removeProperty('--gg-phone-fitted-width')
  if (!body || body.querySelector('table, pre, img, video, .katex-display, iframe')) return
  const width = bubble.getBoundingClientRect().width
  const height = body.getBoundingClientRect().height
  if (width <= 44 || height <= parseFloat(getComputedStyle(body).lineHeight)) return
  const sender = bubble.querySelector('.msg-sender')
  const range = document.createRange()
  range.selectNodeContents(sender ?? body)
  const senderWidth = sender ? range.getBoundingClientRect().width : 0
  let low = Math.min(width, Math.max(44, Math.ceil(senderWidth + 20)))
  let high = Math.ceil(width)
  // A real inline time spacer participates in layout; the height test also accounts for its reserved last-line width.
  while (low < high) {
    const candidate = Math.floor((low + high) / 2)
    bubble.style.setProperty('--gg-phone-fitted-width', `${candidate}px`)
    if (body.getBoundingClientRect().height <= height + 0.25) high = candidate
    else low = candidate + 1
  }
  bubble.style.setProperty('--gg-phone-fitted-width', `${low}px`)
}

/** Fit rendered lines, not a text approximation; resizing the output itself cannot trigger a remeasurement loop. */
export function usePhoneTextBubble(ref: RefObject<HTMLDivElement | null>, enabled: boolean, content: string | null | undefined) {
  useLayoutEffect(() => {
    const bubble = ref.current
    const column = bubble?.closest('[data-message-bubble-column]')
    if (!enabled || !bubble || !column) return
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
  }, [ref, enabled, content])
}
