import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, type CSSProperties } from 'react'
import { stopAnimationsOffscreen } from '@gugu/session-shared/animation-visibility'
import { Avatar } from '@/components/Avatar'
import { skyHash, skyRay, type skyOverview, type SkyEdge, type SkySector, type SkySize, type SkyStar } from '../../session/shared/team/organizationSky'

const f1 = (n: number) => Math.round(n * 10) / 10
const tones = ['star', 'working', 'waiting', 'idle'] as const
const delay = (value: number) => ({ '--late': -value + 's' }) as CSSProperties
const place = (x: number, y: number, r = 0) => ({ '--x': f1(x) + 'px', '--y': f1(y) + 'px', '--r': r + 'px' }) as CSSProperties
const move = (x: number, y: number) => 'translate(' + f1(x) + 'px,' + f1(y) + 'px)'

/** The prototype seeds the two layers once. Only the near stars drift as the depth changes. */
function background() {
  let seed = 20261201
  const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647
  const far = Array.from({ length: 170 }, () => ({ x: rnd(), y: rnd(), r: .3 + rnd() * .6, o: .18 + rnd() * .4, tw: rnd() < .3, d: rnd() * 4 }))
  const near = Array.from({ length: 110 }, () => ({ a: rnd() * Math.PI * 2, p: rnd(), r: .5 + rnd(), o: .35 + rnd() * .6 }))
  return { far, near }
}
const dust = background()

export const SkyDust = memo(function SkyDust({ width, height, depth }: { width: number; height: number; depth: number }) {
  const id = useId(), host = useRef<HTMLDivElement>(null)
  const d = Math.hypot(width, height) / 2, cx = width / 2, cy = height / 2, drift = (depth * 1.9) % (Math.PI * 2)
  useEffect(() => stopAnimationsOffscreen(host.current!), [])
  return <div ref={host} className="gg-team-sky-dust"><svg aria-hidden="true">
    <defs>{[1, 2].map(i => <radialGradient key={i} id={id + i} data-cloud={i}>
      <stop offset="0" /><stop offset="1" stopOpacity="0" />
    </radialGradient>)}</defs>
    <circle cx={cx - width * .12} cy={cy} r={Math.min(width, height) * .6} fill={'url(#' + id + '1)'} />
    <circle cx={cx + Math.cos(drift) * width * .24} cy={cy + Math.sin(drift) * height * .2} r={Math.min(width, height) * .5} fill={'url(#' + id + '2)'} />
    {dust.far.map((p, i) => <circle key={i} cx={f1(p.x * width)} cy={f1(p.y * height)} r={p.r} fillOpacity={p.o} data-twinkle={p.tw || undefined} style={delay(p.d)} />)}
    {dust.near.map((p, i) => {
      const f = ((p.p + depth * .42) % 1 + 1) % 1, dist = d * .16 * Math.pow(1 / .16, f)
      const a = p.o * Math.min(1, f * 5) * Math.min(1, (1 - f) * 5)
      return a >= .02 && <circle key={'near' + i} className="gg-team-sky-near" r={p.r * (.6 + f * .9)} fillOpacity={a}
        style={place(cx + Math.cos(p.a) * dist, cy + Math.sin(p.a) * dist)} />
    })}
  </svg></div>
})

type Press = { onOpen: (key: string) => void; onHot: (key: string | null) => void }
const Sector = memo(function Sector({ sector, hot, onHot, onOpen }: { sector: SkySector; hot: boolean } & Press) {
  const id = useId()
  return <g className="gg-team-sky-sector" data-hot={hot || undefined} onPointerEnter={() => onHot(sector.branch.key)} onPointerLeave={() => onHot(null)}
    onClick={event => { event.stopPropagation(); onOpen(sector.branch.key) }}>
    {sector.trails.map((edge, index) => {
      const ray = skyRay(edge)
      return ray && <g key={edge.to.key}>
        <linearGradient id={id + index} gradientUnits="userSpaceOnUse" {...ray}>
          <stop offset="0" stopOpacity=".04" /><stop offset="1" />
        </linearGradient>
        <line {...ray} stroke={'url(#' + id + index + ')'} strokeWidth={hot ? 1.6 : 1.1} strokeLinecap="round" opacity={hot ? .95 : .6} />
      </g>
    })}
    {sector.dots.map(edge => {
      const ray = skyRay(edge)
      return ray && <line key={edge.to.key} {...ray} stroke="var(--team-sky-star)" strokeWidth=".7" opacity={hot ? .5 : .26} />
    })}
    <path d={sector.area}><title>{sector.branch.name}</title></path>
  </g>
})

export function SkyTrails({ sky, hot, onHot, onOpen }: { sky: ReturnType<typeof skyOverview>; hot: string | null } & Press) {
  const hole = useId()
  return <svg className="gg-team-sky-lines" aria-hidden="true">
    <defs><radialGradient id={hole}>
      <stop offset="0" stopColor="var(--bg)" stopOpacity=".92" /><stop offset=".55" stopColor="var(--bg)" stopOpacity=".6" />
      <stop offset="1" stopColor="var(--bg)" stopOpacity="0" />
    </radialGradient></defs>
    <circle cx={sky.center.x} cy={sky.center.y} r={sky.center.r * .78} fill={'url(#' + hole + ')'} />
    {sky.sectors.map(sector => <Sector key={sector.branch.key} sector={sector} hot={hot === sector.branch.key} onHot={onHot} onOpen={onOpen} />)}
  </svg>
}

export function SkyFlow({ edges }: { edges: SkyEdge[] }) {
  const flow = useRef<HTMLDivElement>(null)
  useEffect(() => stopAnimationsOffscreen(flow.current!), [])
  return <div ref={flow} className="gg-team-sky-flow"><svg aria-hidden="true">
    {edges.filter(edge => !edge.dashed).flatMap(edge => {
      const duration = Math.max(1.8, edge.length / 80), hash = skyHash(edge.key)
      const timing = (offset: number) => ({ ...delay(((hash + offset) % 1) * duration),
        '--along': 'path("' + edge.path + '")', '--duration': duration + 's' }) as CSSProperties
      return (edge.small ? [0] : [0, .5]).map(offset => <circle key={edge.key + ':' + offset} r={edge.small ? 1.4 : 1.9}
        style={timing(offset)} />)
    })}
  </svg></div>
}

type Frame = { focus: string; nodes: Map<string, SkyStar> }
type Point = Pick<SkyStar, 'x' | 'y' | 'r'>
/** A disappearing node folds into the closest visible ancestor. On the way back it grows out of that same star. */
function ghost(n: SkyStar, source: Frame, target: Frame, { width, height }: SkySize): Point {
  if (n.key === source.focus && source.nodes.get(target.focus)?.from === n.key) return { x: n.x - width * .42, y: n.y, r: n.r }
  for (let parent = n.from; parent; parent = source.nodes.get(parent)?.from ?? null) {
    const q = target.nodes.get(parent)
    if (q) return { x: q.x, y: q.y, r: Math.min(n.r, q.r) * .5 }
  }
  if (n.tone === 'star' && !n.seat) {
    const children = [...target.nodes.values()].filter(child => source.nodes.get(child.key)?.from === n.key)
    if (children.length) return { x: children.reduce((total, p) => total + p.x, 0) / children.length,
      y: children.reduce((total, p) => total + p.y, 0) / children.length, r: n.r * .3 }
  }
  const cx = width / 2, cy = height / 2
  return { x: cx + (n.x - cx) * 1.6, y: cy + (n.y - cy) * 1.6, r: n.r }
}

const ease = (t: number) => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
const lerp = (a: number, b: number, e: number) => a + (b - a) * e
function draw(a: Point, b: Point, base: number, entering: boolean, leaving: boolean) {
  return Array.from({ length: 25 }, (_, i) => {
    const e = ease(i / 24)
    return { transform: move(lerp(a.x, b.x, e), lerp(a.y, b.y, e)) + ' scale(' + lerp(a.r, b.r, e) / base + ')',
      opacity: entering ? Math.pow(e, 1.3) : leaving ? Math.pow(1 - e, 1.3) : 1 }
  })
}

/** The document clock runs the prototype's 900 ms zoom. Keep exiting geometry only, never duplicate labels or hit targets. */
function useFlight(frame: Frame, size: SkySize) {
  const host = useRef<SVGSVGElement>(null), previous = useRef<Frame>(frame)
  const clear = useRef<() => void>(undefined)
  useLayoutEffect(() => () => clear.current?.(), [])
  useLayoutEffect(() => {
    const layer = host.current!, before = previous.current
    previous.current = frame
    if (before.focus === frame.focus || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    clear.current?.()
    const departing = document.createElementNS('http://www.w3.org/2000/svg', 'g')
    layer.prepend(departing)
    for (const [key, star] of before.nodes) {
      if (frame.nodes.has(key) || star.seat) continue
      const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle')
      dot.setAttribute('r', String(star.r)); dot.setAttribute('fill', 'var(--team-sky-star)')
      departing.append(dot)
      dot.animate(draw(star, ghost(star, before, frame, size), star.r, false, true), { duration: 900, fill: 'forwards' })
    }
    for (const el of layer.querySelectorAll<SVGGElement>('[data-star]')) {
      const key = el.dataset.star!, star = frame.nodes.get(key)!, old = before.nodes.get(key)
      el.animate(draw(old ?? ghost(star, frame, before, size), star, star.r, !old, false), 900)
    }
    const timer = setTimeout(() => departing.remove(), 1050)
    clear.current = () => { clearTimeout(timer); departing.remove() }
  }, [frame, size])
  return host
}

export function SkyStars({ stars, size, focus }: { stars: SkyStar[]; size: SkySize; focus: string }) {
  const id = useId(), frame = useMemo(() => ({ focus, nodes: new Map(stars.map(star => [star.key, star])) }), [focus, stars])
  const host = useFlight(frame, size)
  return <><svg ref={host} className="gg-team-sky-stars" aria-hidden="true">
    <defs>{tones.map(tone => <radialGradient key={tone} id={id + tone} data-tone={tone}><stop offset="0" />{tone === 'star' && <stop offset=".3" />}<stop offset="1" /></radialGradient>)}</defs>
    {stars.map(n => !n.seat && <g key={n.key} className="gg-team-sky-star" data-star={n.key} data-tone={n.tone} style={place(n.x, n.y)}>
      {n.tone !== 'more' && <circle r={f1(n.r * (n.tone === 'star' ? 3.4 : 3))} fill={'url(#' + id + n.tone + ')'} opacity={n.tone === 'star' ? n.glow : undefined} />}
      <circle className="gg-team-sky-core" r={f1(n.r)} fillOpacity={n.tone === 'star' ? .45 + .55 * n.glow : undefined} />
      {n.tone === 'more' && <circle r={f1(n.r * .3)} fill="var(--faint-fg)" />}
    </g>)}
  </svg>
  {stars.map(n => n.seat && <span key={n.key} className="gg-team-sky-person" aria-hidden="true"
    style={place(n.x, n.y, n.r)}>
    <Avatar name={n.seat.name} avatarUrl={n.seat.avatar} seed={n.seat.identity_id} isAgent={false} size={Math.round(n.r * 2)} /></span>)}</>
}
