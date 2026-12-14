import { useLayoutEffect, useRef } from 'react'
import { skyCrowd, skyCurve, skyRay, type SkySize, type SkyStar } from '../../session/shared/team/organizationSky'

type Frame = { focus: string; stars: SkyStar[]; layer: HTMLDivElement; scale: number; size: SkySize }
type Pose = Pick<SkyStar, 'x' | 'y' | 'r'>
type Point = SkyStar & { opacity: number; restRadius: number }
type Points = Map<string, Point>
const duration = 900
const ease = (t: number) => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
const lerp = (a: number, b: number, e: number) => a + (b - a) * e

/** Work in the incoming view's coordinates. The phone overview and its departments have different scales. */
function points(frame: Frame, ratio: number): Points {
  return new Map(frame.stars.map(n => [n.key, { ...n, x: n.x * ratio, y: n.y * ratio, r: n.r * ratio, opacity: 1, restRadius: n.r * ratio }]))
}

function ghost(n: Point, source: Points, target: Points, focus: string, { width, height }: SkySize): Pose {
  if (source.get(focus)?.from === n.key) return { x: n.x - width * .42, y: n.y, r: n.r }
  for (let parent = n.from; parent; parent = source.get(parent)?.from ?? null) {
    const q = target.get(parent)
    if (q) return { x: q.x, y: q.y, r: Math.min(n.r, q.r) * .5 }
  }
  if (n.tone === 'star' && !n.seat && !n.crowd) {
    const children = [...target.values()].filter(child => source.get(child.key)?.from === n.key)
    if (children.length) return { x: children.reduce((sum, p) => sum + p.x, 0) / children.length,
      y: children.reduce((sum, p) => sum + p.y, 0) / children.length, r: n.r * .3 }
  }
  return { x: width / 2 + (n.x - width / 2) * 1.6, y: height / 2 + (n.y - height / 2) * 1.6, r: n.r }
}

function trajectories(before: Frame, after: Frame, initial: Points) {
  const end = points(after, 1), current = new Map<string, Point>()
  const steps = [...new Set([...initial.keys(), ...end.keys()])].map(key => {
    const a = initial.get(key), b = end.get(key)
    const from = a ?? ghost(b!, end, initial, before.focus, after.size)
    const to = b ?? ghost(a!, initial, end, after.focus, after.size)
    const point = { ...(b ?? a!) }
    current.set(key, point)
    return (e: number) => {
      point.x = lerp(from.x, to.x, e)
      point.y = lerp(from.y, to.y, e)
      point.r = lerp(from.r, to.r, e)
      point.opacity = a && b ? lerp(a.opacity, 1, e) : (a?.opacity ?? 1) * Math.pow(a ? 1 - e : e, 1.3)
    }
  })
  return { current, end, advance: (e: number) => { for (const step of steps) step(e) } }
}

type Line = SVGLineElement | SVGPathElement
function lineMotion(line: Line, nodes: Points, current: Points, ratio: number) {
  const key = line.dataset.end!, parent = nodes.get(key)!.from!
  const from = current.get(parent)!, to = current.get(key)!
  if (line instanceof SVGPathElement) {
    const small = line.hasAttribute('data-small')
    return () => { line.setAttribute('d', skyCurve(from, to, small).path) }
  }
  const gradient = line.previousElementSibling instanceof SVGLinearGradientElement ? line.previousElementSibling : null
  return () => {
    const ray = skyRay({ from, to })
    line.style.visibility = ray ? '' : 'hidden'
    if (!ray) return
    for (const k of ['x1', 'x2', 'y1', 'y2'] as const) {
      const value = String(ray[k] / ratio)
      line.setAttribute(k, value)
      gradient?.setAttribute(k, value)
    }
  }
}

const labels = '.gg-team-sky-word, .gg-team-sky-item, .gg-team-sky-focus, .gg-team-sky-center'
function crowdMotion(lines: SVGSVGElement, nodes: Points, current: Points, ratio: number) {
  const groups = new Map<string, { from: Point; to: Point }[]>()
  for (const node of nodes.values()) {
    if (!node.crowd) continue
    let group = groups.get(node.crowd)
    if (!group) { group = []; groups.set(node.crowd, group) }
    group.push({ from: current.get(node.from!)!, to: current.get(node.key)! })
  }
  return [...lines.querySelectorAll<SVGGElement>('[data-crowd]')].map(group => {
    const dots = groups.get(group.dataset.crowd!) ?? []
    const rays = group.querySelector('[data-rays]')!, cores = group.querySelector('.gg-team-sky-core')!
    return () => {
      const path = skyCrowd(dots, ratio)
      rays.setAttribute('d', path.rays)
      cores.setAttribute('d', path.cores)
    }
  })
}

/** Bind the two SVGs just once per data change. Every edge reads the very same point as its core. */
function layerMotion(layer: HTMLElement, nodes: Points, current: Points, ratio: number, arriving?: Points) {
  const lines = layer.querySelector<SVGSVGElement>('.gg-team-sky-lines')!
  const rays = [...lines.querySelectorAll<Line>('[data-end]')].map(line => lineMotion(line, nodes, current, ratio))
  const words = layer.querySelectorAll<HTMLElement>(labels)
  const crowds = crowdMotion(lines, nodes, current, ratio)
  const stars = [...layer.querySelectorAll<HTMLElement | SVGGElement>('[data-star]')].map(el => {
    const key = el.dataset.star!, point = current.get(key)!, base = nodes.get(key)!
    if (arriving?.has(key)) {
      el.style.opacity = '0'
      return () => {}
    }
    if (el instanceof SVGGElement) {
      return () => {
        el.setAttribute('opacity', String(point.opacity))
        el.setAttribute('transform', 'translate(' + point.x / ratio + ' ' + point.y / ratio + ') scale(' + point.r / base.restRadius + ')')
      }
    }
    return () => {
      el.style.opacity = String(point.opacity)
      el.style.transform = 'translate(' + point.x / ratio + 'px,' + point.y / ratio + 'px) scale(' + point.r / base.restRadius + ')'
    }
  })
  layer.dataset.flying = ''
  return (e: number) => {
    const alpha = String(arriving ? Math.max(0, 1 - e * 2.2) : Math.max(0, (e - .55) / .45))
    for (const label of words) label.style.opacity = alpha
    lines.style.opacity = String((arriving ? 1 - e : e) ** 2)
    for (const step of stars) step()
    for (const step of rays) step()
    for (const step of crowds) step()
  }
}

function draw(before: Frame, after: Frame, initial: Points) {
  const { current, end, advance } = trajectories(before, after, initial)
  const outgoing = layerMotion(before.layer, initial, current, before.scale / after.scale, end)
  const incoming = layerMotion(after.layer, end, current, 1)
  return { current, render(e: number) { advance(e); outgoing(e); incoming(e) } }
}

function zoom(before: Frame, after: Frame, exit: HTMLDivElement, initial: Points, release: () => void) {
  const ratio = before.scale / after.scale
  // The keyed outgoing layer is already detached. The inert slot keeps its labels and trails for one flight only.
  const old = before.layer
  old.style.width = before.size.width + 'px'
  old.style.height = before.size.height + 'px'
  old.style.transform = 'scale(' + ratio + ')'
  exit.replaceChildren(old)
  let target = after, drawing = draw(before, after, initial)
  let raf = 0, timer = 0, e = 0
  const finish = () => {
    release()
    cancelAnimationFrame(raf)
    clearTimeout(timer)
    exit.replaceChildren()
    const layer = target.layer
    drawing.render(1)
    layer.querySelectorAll<HTMLElement>('[data-star]').forEach(el => {
      el.removeAttribute('transform')
      el.removeAttribute('opacity')
      el.style.removeProperty('transform')
      el.style.removeProperty('opacity')
    })
    layer.querySelector<SVGSVGElement>('.gg-team-sky-lines')!.style.removeProperty('opacity')
    layer.querySelectorAll<HTMLElement>(labels).forEach(el => el.style.removeProperty('opacity'))
    // Resolve the last avatar pose before restoring transitions. A dropped frame would otherwise trigger a second glide.
    const avatar = layer.querySelector('.gg-team-sky-person')
    if (avatar) void getComputedStyle(avatar).opacity
    delete layer.dataset.flying
  }
  const start = performance.now()
  const step = (time: number) => {
    const t = Math.max(0, (time - start) / duration)
    if (t >= 1) { finish(); return }
    e = ease(t)
    drawing.render(e)
    raf = requestAnimationFrame(step)
  }
  drawing.render(0)
  raf = requestAnimationFrame(step)
  timer = window.setTimeout(finish, duration + 150)
  return {
    pose: () => drawing.current,
    update(next: Frame) {
      target = next
      drawing = draw(before, next, initial)
      drawing.render(e)
    },
    finish,
  }
}

export function useSkyFlight(focus: string, stars: SkyStar[], size: SkySize, scale: number) {
  const layer = useRef<HTMLDivElement>(null), exit = useRef<HTMLDivElement>(null)
  const previous = useRef<Frame | null>(null), flight = useRef<ReturnType<typeof zoom> | null>(null)
  useLayoutEffect(() => () => flight.current?.finish(), [])
  useLayoutEffect(() => {
    const frame = { focus, stars, size, scale, layer: layer.current! }, before = previous.current
    previous.current = frame
    if (!before) return
    const active = flight.current
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { active?.finish(); return }
    if (before.focus === focus) { active?.update(frame); return }
    const initial = points(before, before.scale / scale)
    if (active) {
      for (const [key, n] of initial) {
        const pose = active.pose().get(key)
        if (pose) {
          const ratio = before.scale / scale
          Object.assign(n, { x: pose.x * ratio, y: pose.y * ratio, r: pose.r * ratio, opacity: pose.opacity })
        }
      }
      active.finish()
    }
    flight.current = zoom(before, frame, exit.current!, initial, () => { flight.current = null })
  }, [focus, stars, size, scale])
  return { layer, exit }
}
