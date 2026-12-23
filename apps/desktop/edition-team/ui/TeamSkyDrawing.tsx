import { memo, useEffect, useId, useMemo, useRef, type CSSProperties } from 'react'
import { stopAnimationsOffscreen } from '@gugu/edition-api/session-shared/animation-visibility'
import { Avatar } from '@gugu/edition-api/components/Avatar'
import { skyCrowd, skyHash, skyRay, type skyOverview, type SkyEdge, type SkySector, type SkyStar } from '../domain/organizationSky'

const f1 = (n: number) => Math.round(n * 10) / 10
const tones = ['star', 'working', 'waiting', 'idle'] as const
const delay = (value: number) => ({ '--late': -value + 's' }) as CSSProperties
const place = (x: number, y: number, r = 0) => ({ '--x': f1(x) + 'px', '--y': f1(y) + 'px', '--r': r + 'px' }) as CSSProperties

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
  const id = useId(), crowd = useMemo(() => skyCrowd(sector.dots), [sector])
  return <g className="gg-team-sky-sector" data-hot={hot || undefined} onPointerEnter={() => onHot(sector.branch.key)} onPointerLeave={() => onHot(null)}
    onClick={event => { event.stopPropagation(); onOpen(sector.branch.key) }}>
    {sector.trails.map((edge, index) => {
      const ray = skyRay(edge)
      return ray && <g key={edge.to.key}>
        <linearGradient id={id + index} gradientUnits="userSpaceOnUse" {...ray}>
          <stop offset="0" stopOpacity=".04" /><stop offset="1" />
        </linearGradient>
        <line data-end={edge.to.key} {...ray} stroke={'url(#' + id + index + ')'} strokeWidth={hot ? 1.6 : 1.1} strokeLinecap="round" opacity={hot ? .95 : .6} />
      </g>
    })}
    <g data-crowd={sector.branch.key}>
      <path data-rays="" d={crowd.rays} stroke="var(--team-sky-star)" strokeWidth=".7" fill="none" opacity={hot ? .5 : .26} />
      <path className="gg-team-sky-core" d={crowd.cores} fill="var(--team-sky-star)" fillOpacity=".67" stroke="var(--team-sky-star)" strokeWidth="2" strokeOpacity=".05" />
    </g>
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

export function SkyStars({ stars }: { stars: SkyStar[] }) {
  const id = useId()
  return <><svg className="gg-team-sky-stars" aria-hidden="true">
    <defs>{tones.map(tone => <radialGradient key={tone} id={id + tone} data-tone={tone}><stop offset="0" />{tone === 'star' && <stop offset=".3" />}<stop offset="1" /></radialGradient>)}</defs>
    {stars.map(n => !n.seat && !n.crowd && <g key={n.key} className="gg-team-sky-star" data-star={n.key} data-tone={n.tone} style={place(n.x, n.y)}>
      {n.tone !== 'more' && <circle r={f1(n.r * (n.tone === 'star' ? 3.4 : 3))} fill={'url(#' + id + n.tone + ')'} opacity={n.tone === 'star' ? n.glow : undefined} />}
      <circle className="gg-team-sky-core" r={f1(n.r)} fillOpacity={n.tone === 'star' ? .45 + .55 * n.glow : undefined} />
      {n.tone === 'more' && <circle r={f1(n.r * .3)} fill="var(--faint-fg)" />}
    </g>)}
  </svg>
  {stars.map(n => n.seat && <span key={n.key} className="gg-team-sky-person" data-star={n.key} aria-hidden="true"
    style={place(n.x, n.y, n.r)}>
    <Avatar name={n.seat.name} avatarUrl={n.seat.avatar} seed={n.seat.identity_id} isAgent={false} size={Math.round(n.r * 2)} /></span>)}</>
}
