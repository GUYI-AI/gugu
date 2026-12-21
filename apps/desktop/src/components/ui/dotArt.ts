/**
 * Dot-matrix drawings. One drawing is a ring of pictures made of the same dots. It is still until someone taps it;
 * a tap sends the dots, nearest to the finger first, to their places in the next picture. After the last comes the first.
 */

/** x, y and radius in px on the 160 × 104 sheet, density 0–1. */
type Dot = readonly [x: number, y: number, r: number, density: number]

/** `counts`: dots in each picture. `data`: base64 columns of every picture, then where each dot goes in the next one. */
export interface DotPattern { counts: number[]; data: string }

interface MovingDot { x: number; y: number; r: number; density: number; glow: number; vx: number; vy: number; vr: number; slot: number; aim: Dot; next: Dot; leavesAt: number }

const SHEET = { width: 160, height: 104 }
const SPRING = 13 // per second, critically damped: a picture settles in about 0.7 s
const DENSITY_FADE = 10
const GLOW_FADE = 4.5
const DENSITY_STEPS = 24
const GLOW_STEPS = 6
/** The densities were tuned on a slightly softer ink than --fg. */
const INK = 0.943
const CONTROLS = 'a, button, input, select, textarea, [role="button"], [contenteditable]'

function readPattern({ counts, data }: DotPattern) {
  const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0))
  let at = 0
  const column = (n: number) => bytes.subarray(at, at += n)
  const wideColumn = (n: number) => { const low = column(n), high = column(n); return Array.from(low, (byte, i) => byte + high[i]! * 256) }
  const pictures = counts.map((n) => {
    const x = wideColumn(n), y = wideColumn(n), r = column(n), density = column(n)
    return x.map((_, i): Dot => [x[i]! / 100, y[i]! / 100, r[i]! / 100, density[i]! / 100])
  })
  // Every picture moves the same number of dots: a smaller one has some of its dots stand two to a place.
  const total = Math.max(...counts)
  const places = pictures.map((dots) => {
    const spare = total - dots.length
    return [...dots, ...Array.from({ length: spare }, (_, k) => dots[Math.floor((k + 0.5) * dots.length / spare)]!)]
  })
  return { pictures, places, moves: counts.map(() => wideColumn(total)) }
}

/** The longest whole number of CSS px within `size` that is whole in device px too: fine dots blur when the browser rescales a canvas. */
function sharpLength(size: number, ratio: number): number {
  for (let px = size; px > size - 8; px -= 1) if (Math.abs(px * ratio - Math.round(px * ratio)) < 0.01) return px
  return size
}

/** Draws into `canvas`, sized to `host`. Taps count anywhere in the block `host` belongs to, except on its controls. Returns the cleanup. */
export function mountDotArt(host: HTMLElement, canvas: HTMLCanvasElement, pattern: DotPattern): () => void {
  const context = canvas.getContext('2d')
  if (!context) return () => {} // a decoration: the page reads the same without it
  const { pictures, places, moves } = readPattern(pattern)
  const dots = places[0]!.map((dot, slot): MovingDot => ({ x: dot[0], y: dot[1], r: dot[2], density: dot[3], glow: 0, vx: 0, vy: 0, vr: 0, slot, aim: dot, next: dot, leavesAt: 0 }))
  const listeners = new AbortController()
  const { signal } = listeners
  let shown = 0, clock = 0, frame = 0, lastFrame = 0, moving = false
  let ratio = 0, scale = 0, left = 0, top = 0, ink = '', touch = '', dark = false

  const strength = (density: number) => INK * (dark && density > 0.01 ? Math.min(0.84, 1.13 * density ** 0.66) : density)

  function paint() {
    if (!scale) return // not laid out yet
    const c = context!
    c.setTransform(1, 0, 0, 1, 0, 0)
    c.globalCompositeOperation = 'source-over'
    c.clearRect(0, 0, canvas.width, canvas.height)
    c.setTransform(scale, 0, 0, scale, left, top)
    // Dots of one shade are one path: hundreds of dots take a few dozen fills.
    const shades = new Map<number, Path2D>()
    const add = (x: number, y: number, r: number, density: number, glow: number) => {
      const shade = Math.round(density * DENSITY_STEPS) * (GLOW_STEPS + 1) + Math.round(glow * GLOW_STEPS)
      const path = shades.get(shade) ?? new Path2D()
      shades.set(shade, path)
      const radius = Math.max(0.15, r)
      path.moveTo(x + radius, y)
      path.arc(x, y, radius, 0, Math.PI * 2)
    }
    if (moving) for (const dot of dots) add(dot.x, dot.y, dot.r, dot.density, dot.glow)
    else for (const [x, y, r, density] of pictures[shown]!) add(x, y, r, density, 0)
    for (const [shade, path] of [...shades].sort((a, b) => a[0] - b[0])) {
      const glow = (shade % (GLOW_STEPS + 1)) / GLOW_STEPS
      const density = Math.floor(shade / (GLOW_STEPS + 1)) / DENSITY_STEPS
      // Clear the dot's place first: a dot over another replaces it instead of adding up.
      c.globalCompositeOperation = 'destination-out'
      c.globalAlpha = 1
      c.fill(path)
      c.globalCompositeOperation = 'lighter'
      c.globalAlpha = (1 - glow) * strength(density)
      c.fillStyle = ink
      c.fill(path)
      if (glow > 0) {
        c.globalAlpha = glow
        c.fillStyle = touch
        c.fill(path)
      }
    }
  }

  function settle() {
    moving = false
    for (const dot of dots) {
      dot.aim = dot.next
      ;[dot.x, dot.y, dot.r, dot.density] = dot.next
      dot.vx = dot.vy = dot.vr = dot.glow = 0
    }
  }

  function step(seconds: number) {
    clock += seconds
    const pull = Math.exp(-SPRING * seconds), fade = Math.exp(-DENSITY_FADE * seconds), dim = Math.exp(-GLOW_FADE * seconds)
    let busy = false
    const spring = (value: number, speed: number, to: number): [number, number] => {
      const gap = value - to, turn = (speed + SPRING * gap) * seconds
      const nextValue = to + (gap + turn) * pull, nextSpeed = (speed - SPRING * turn) * pull
      if (Math.abs(nextValue - to) > 0.04 || Math.abs(nextSpeed) > 0.8) busy = true
      return [nextValue, nextSpeed]
    }
    for (const dot of dots) {
      if (clock >= dot.leavesAt) dot.aim = dot.next
      else busy = true
      const [x, y, r, density] = dot.aim
      ;[dot.x, dot.vx] = spring(dot.x, dot.vx, x)
      ;[dot.y, dot.vy] = spring(dot.y, dot.vy, y)
      ;[dot.r, dot.vr] = spring(dot.r, dot.vr, r)
      dot.density = density + (dot.density - density) * fade
      dot.glow *= dim
      if (dot.glow > 0.05 || Math.abs(dot.density - density) > 0.02) busy = true
    }
    if (!busy) settle()
  }

  function onFrame(time: number) {
    step(Math.min(0.034, Math.max(0, (time - lastFrame) / 1000)))
    lastFrame = time
    paint()
    frame = moving ? requestAnimationFrame(onFrame) : 0
  }

  function onTap(event: MouseEvent) {
    if ((event.target as Element).closest(CONTROLS)) return
    const box = canvas.getBoundingClientRect()
    // A tap beside the drawing spreads from the edge nearest to it.
    const x = Math.min(SHEET.width - 24, Math.max(24, ((event.clientX - box.left) * ratio - left) / scale))
    const y = Math.min(SHEET.height - 16, Math.max(16, ((event.clientY - box.top) * ratio - top) / scale))
    const move = moves[shown]!
    shown = (shown + 1) % pictures.length
    moving = true
    for (const dot of dots) {
      dot.slot = move[dot.slot]!
      dot.next = places[shown]![dot.slot]!
      const distance = Math.hypot(dot.x - x, dot.y - y)
      dot.leavesAt = clock + Math.min(0.17, distance / 620)
      if (distance < 22) dot.glow = Math.max(dot.glow, 1 - distance / 30)
    }
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) settle()
    paint()
    if (moving && !frame) {
      lastFrame = performance.now()
      frame = requestAnimationFrame(onFrame)
    }
  }

  function fit() {
    // The laid-out size: a popover that is still growing scales what getBoundingClientRect returns.
    const { clientWidth, clientHeight } = host
    if (!clientWidth || !clientHeight) return settle() // hidden: nothing to move for
    if (ratio !== devicePixelRatio) {
      ratio = devicePixelRatio
      matchMedia(`(resolution: ${ratio}dppx)`).addEventListener('change', fit, { once: true, signal })
    }
    const width = sharpLength(clientWidth, ratio), height = sharpLength(clientHeight, ratio)
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
    scale = Math.min(canvas.width / SHEET.width, canvas.height / SHEET.height)
    left = Math.round((canvas.width - SHEET.width * scale) / 2)
    top = Math.round((canvas.height - SHEET.height * scale) / 2)
    Object.assign(canvas.style, {
      width: `${width}px`, height: `${height}px`,
      left: `${Math.round((clientWidth - width) / 2)}px`, top: `${Math.round((clientHeight - height) / 2)}px`,
    })
    paint()
  }

  function recolor() {
    const style = getComputedStyle(host)
    ink = style.color
    touch = style.getPropertyValue('--ok')
    dark = document.documentElement.dataset.theme === 'dark'
    paint()
  }

  host.parentElement!.addEventListener('click', onTap, { signal })
  const size = new ResizeObserver(fit)
  size.observe(host)
  const theme = new MutationObserver(recolor)
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  recolor()
  fit()

  return () => {
    listeners.abort()
    size.disconnect()
    theme.disconnect()
    cancelAnimationFrame(frame)
  }
}
