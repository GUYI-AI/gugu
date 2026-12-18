import { useLayoutEffect, useRef } from 'react'

type Edge = { x: number; v: number }
type Motion = { left: Edge; right: Edge; stop(): void }

function step(edge: Edge, goal: number, stiffness: number, damping: number, elapsed: number) {
  const h = elapsed / 8
  for (let i = 0; i < 8; i++) {
    edge.v += (stiffness * (goal - edge.x) - damping * edge.v) * h
    edge.x += edge.v * h
  }
}

function atRest(edge: Edge, goal: number) {
  return Math.abs(edge.x - goal) < 0.15 && Math.abs(edge.v) < 4.5
}

// Two independently damped edges on taps only. Dragging is owned by the native snap pager.
export function usePhoneTabMotion() {
  const motion = useRef<Motion | null>(null)
  useLayoutEffect(() => () => motion.current?.stop(), [])
  return (button: HTMLButtonElement) => {
    const rail = button.parentElement
    const current = rail?.querySelector<HTMLElement>('[aria-current="page"]')
    if (!rail || !current || button === current || !button.offsetWidth || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const left = motion.current?.left ?? { x: current.offsetLeft, v: 0 }
    const right = motion.current?.right ?? { x: current.offsetLeft + current.offsetWidth, v: 0 }
    motion.current?.stop()
    const width = button.offsetWidth
    const height = button.offsetHeight
    const start = button.offsetLeft
    const end = start + width
    const forward = start > left.x
    const lead = forward ? right : left
    const trail = forward ? left : right
    const held = trail.x
    const cells = Array.from(rail.querySelectorAll('button'), el => ({ el, center: el.offsetLeft + el.offsetWidth / 2 }))
    let frame: number
    let last = performance.now()
    let elapsed = 0
    const stop = () => {
      cancelAnimationFrame(frame)
      delete rail.dataset.liquid
      for (const key of ['--pill-left', '--pill-width', '--pill-inset']) rail.style.removeProperty(key)
      for (const { el } of cells) el.style.removeProperty('--pill-color')
      motion.current = null
    }
    const paint = () => {
      const span = right.x - left.x
      rail.style.setProperty('--pill-left', left.x + 'px')
      rail.style.setProperty('--pill-width', span + 'px')
      rail.style.setProperty('--pill-inset', height * 0.08 * Math.max(0, span / width - 1) + 'px')
      const mid = (left.x + right.x) / 2
      for (const { el, center } of cells) {
        const amount = Math.round(100 * Math.max(0, 1 - Math.abs(center - mid) / width))
        el.style.setProperty('--pill-color', 'color-mix(in oklab, var(--fg) ' + amount + '%, var(--phone-nav-idle))')
      }
    }
    const tick = (now: number) => {
      const dt = Math.max(0, Math.min(0.034, (now - last) / 1000))
      last = now
      elapsed += dt
      step(lead, forward ? end : start, 560, 30, dt)
      step(trail, elapsed <= 0.095 ? held : forward ? start : end, 230, 24, dt)
      if (right.x - left.x > 2 * width) {
        trail.x = lead.x + (forward ? -2 : 2) * width
        trail.v = forward ? Math.max(left.v, right.v) : Math.min(left.v, right.v)
      }
      if (elapsed > 0.1 && atRest(left, start) && atRest(right, end)) return stop()
      paint()
      frame = requestAnimationFrame(tick)
    }
    rail.dataset.liquid = ''
    paint()
    frame = requestAnimationFrame(tick)
    motion.current = { left, right, stop }
  }
}
