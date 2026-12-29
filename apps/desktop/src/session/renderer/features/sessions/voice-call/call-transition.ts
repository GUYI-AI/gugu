import { windowCall } from './window-call'

// The two portals can commit in either order. Keep the last painted position
// across the gap and measure the moving surface before reversing direction.
let previous: { element: HTMLElement; rect: DOMRect; owner: () => void } | undefined
let flight: HTMLElement | undefined
let reveal: Animation | undefined

export function trackCallSurface(element: HTMLElement | null) {
  const owner = windowCall.get()?.close
  if (!element || !owner || !element.animate) return
  const source = previous
  const rect = element.getBoundingClientRect()
  const current = { element, rect, owner }
  previous = current
  const live = source?.element.getBoundingClientRect()
  if (source && live?.width) source.rect = live
  const from = flight?.getBoundingClientRect() ?? source?.rect
  if (source?.owner === owner && source.rect.width && from?.width && rect.width &&
      source.element.hasAttribute('data-window-voice-call') !== element.hasAttribute('data-window-voice-call') &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    reveal?.cancel()
    moveSurface(source.element, element, source.rect, from, rect)
  }
  return () => {
    if (previous !== current) return
    const last = element.getBoundingClientRect()
    if (last.width) current.rect = last
    if (windowCall.get()?.close !== owner) {
      previous = undefined
      flight?.remove()
      flight = undefined
      reveal?.cancel()
    }
  }
}

function moveSurface(outgoing: HTMLElement, target: HTMLElement, original: DOMRect, from: DOMRect, to: DOMRect) {
  // A transient copy can cross both panels' overflow clips. Only the real
  // control accepts input and participates in accessibility navigation.
  const copy = document.createElement('div')
  const next = target.cloneNode(true) as HTMLElement
  const last = outgoing.cloneNode(true) as HTMLElement
  for (const layer of [last, next]) {
    layer.removeAttribute('data-window-voice-call')
    Object.assign(layer.style, { position: 'absolute', inset: '0', width: '100%', maxWidth: 'none', height: '100%', margin: '0' })
    copy.append(layer)
  }
  // Lay out each face at its native size so buttons never wrap mid-flight.
  Object.assign(last.style, {
    width: `${original.width}px`, height: `${original.height}px`, transformOrigin: 'top left',
    transform: `scale(${to.width / original.width}, ${to.height / original.height})`,
  })
  if (outgoing.closest('[data-compact]') || target.closest('[data-compact]')) {
    copy.setAttribute('data-compact', '')
  }
  flight?.remove()
  copy.inert = true
  copy.setAttribute('aria-hidden', 'true')
  copy.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'))
  Object.assign(copy.style, {
    position: 'fixed', left: `${to.left}px`, top: `${to.top}px`, width: `${to.width}px`,
    height: `${to.height}px`, margin: '0', zIndex: 'var(--z-chrome)', pointerEvents: 'none',
  })
  document.body.append(copy)
  flight = copy
  const dx = from.left + from.width / 2 - to.left - to.width / 2
  const dy = from.top + from.height / 2 - to.top - to.height / 2
  const duration = 340
  last.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 180, fill: 'forwards' })
  next.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160 })
  const animation = copy.animate([
    { transform: `translate(${dx}px, ${dy}px) scale(${from.width / to.width}, ${from.height / to.height})` },
    { transform: 'none' },
  ], { duration, easing: 'cubic-bezier(.22,.72,.22,1)' })
  reveal = target.animate([{ opacity: 0 }, { opacity: 0 }], duration)
  animation.onfinish = () => {
    copy.remove()
    if (flight === copy) {
      flight = undefined
      reveal = undefined
    }
  }
}
