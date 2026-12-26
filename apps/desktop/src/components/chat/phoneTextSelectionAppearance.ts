import type { NativeTextSelectionAppearance } from '@/platform/nativeTextSelection'
import { createPhoneTextSelectionColorReader } from './phoneTextSelectionColor'

/** Where the chat shows its messages: its scroll box, less what floats over the bottom of it (the composer), which the box keeps as scroll padding. */
function visibleArea(element: HTMLElement) {
  let box = element.parentElement!
  while (box.parentElement && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement
  const { x, y, width, height } = box.getBoundingClientRect()
  return { x, y, width, height: height - (Number.parseFloat(getComputedStyle(box).scrollPaddingBottom) || 0) }
}

/** Read the restored message, after the lifted menu has released it. Values remain CSS pixels. */
export function phoneTextSelectionAppearance(element: HTMLElement): NativeTextSelectionAppearance {
  const bounds = element.getBoundingClientRect()
  const style = getComputedStyle(element)
  const fontSize = Number.parseFloat(style.fontSize) || 16
  const rgb = createPhoneTextSelectionColorReader(element.ownerDocument)(style.color)
  const color = '#' + [rgb.red, rgb.green, rgb.blue].map(value => Math.round(value).toString(16).padStart(2, '0')).join('')
  const bubble = (element.closest('[data-message-bubble]') ?? element).getBoundingClientRect()
  return {
    x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
    bubble: { x: bubble.x, y: bubble.y, width: bubble.width, height: bubble.height }, clip: visibleArea(element),
    viewportWidth: window.innerWidth, fontSize, lineHeight: Number.parseFloat(style.lineHeight) || fontSize * 1.5, color,
  }
}
