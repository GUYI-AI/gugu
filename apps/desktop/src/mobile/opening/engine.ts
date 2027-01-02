/**
 * The approved phone opening (design: 定稿, flock of swallows over a ball of dots). A ball of screen dots settles,
 * swallows fly off it and land as the dotted word gugu, then the ball scatters upwards and the word gathers into
 * the bird on the sign-in page underneath. Geometry, timing and colours are the design's; change them there first.
 */
import motionDocument from '../../lib/startup-motion.html?raw'

type Point = [number, number]
export interface OpeningOptions {
  width: number
  height: number
  dpr: number
  dark: boolean
  /** The sign-in page's ground, as red, green and blue from 0 to 1. */
  ground: number[]
  /** Reduced motion: one still frame, then a fade. */
  reduced: boolean
  /** Where the sign-in page's bird sits; the dots of the word end on its outline. */
  landing: { left: number; top: number; width: number }
  onDrawn(): void
  onDone(): void
  onError(error: unknown): void
}

const FAMILY = 'GuguOpening'
const BIRDS = 16
const BALL_POINTS = 6200
const ENTER_MS = 2100

/** The dot letters take their shape from Manrope, which the startup document already carries. */
export async function loadOpeningFont(): Promise<void> {
  const source = /url\((data:font\/woff2;base64,[^)]+)\)/.exec(motionDocument)?.[1]
  if (!source) throw new Error('the startup document carries no font')
  document.fonts.add(await new FontFace(FAMILY, `url(${source})`, { weight: '400' }).load())
}

// The swallow, as pages/login/brand-motion.html draws it.
function trace(c: CanvasRenderingContext2D, q: number[][]) {
  const n = q.length - 1, end = (k: number): Point => k ? [q[k]![2]!, q[k]![3]!] : [q[0]![0]!, q[0]![1]!], poly: Point[] = [end(0)];
  for (let k = 1; k <= n; k++) poly.push([q[k]![0]!, q[k]![1]!], end(k));
  let a = 0; for (let i = 0; i < poly.length; i++) { const p = poly[i]!, r = poly[(i + 1) % poly.length]!; a += p[0] * r[1] - r[0] * p[1]; }
  if (a >= 0) { c.moveTo(...end(0)); for (let k = 1; k <= n; k++) c.quadraticCurveTo(q[k]![0]!, q[k]![1]!, q[k]![2]!, q[k]![3]!); }
  else { c.moveTo(...end(n)); for (let k = n; k >= 1; k--) c.quadraticCurveTo(q[k]![0]!, q[k]![1]!, ...end(k - 1)); }
  c.closePath();
}

const BODY = [[-16, 1, 2.2], [-11, .8, 3.6], [-5, .3, 5], [1, 0, 6], [7, -.5, 6.2], [12, -1.2, 5.6], [16.5, -2.2, 5.2], [20, -3, 5.4]].flatMap((p, i, a) => i ? [1, 2, 3].map(t => a[i - 1]!.map((v, j) => v + (p[j]! - v) * t / 3)) : [p]) as [number, number, number][];
function bird(c: CanvasRenderingContext2D, ph: number, flare: number, yaw: number, pitch: number, roll: number) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), cr = Math.cos(roll), sr = Math.sin(roll), ce = .9397, se = .342;
  const pr = (x: number, y: number, z: number): Point => {
    const y1 = y * cr - z * sr, z1 = y * sr + z * cr, x2 = x * cp + y1 * sp, y2 = y1 * cp - x * sp;
    return [x2 * cy - z1 * sy, y2 * ce - (x2 * sy + z1 * cy) * se];
  };
  const pp = (...a: number[]) => { const r: number[] = []; for (let i = 0; i < a.length; i += 3) r.push(...pr(a[i]!, a[i + 1]!, a[i + 2]!)); return r; };
  c.beginPath();
  for (const [x, y, r] of BODY) { const [X, Y] = pr(x, y, 0); c.moveTo(X + r, Y); c.arc(X, Y, r, 0, 6.2832); }

  const [bx0, by0] = pr(24.5, -2.8, 0), [tx, ty] = pr(29.5, -2, 0), dl = Math.hypot(tx - bx0, ty - by0);
  if (dl > .5) { const nx = -(ty - by0) / dl * 1.9, ny = (tx - bx0) / dl * 1.9; trace(c, [[bx0 + nx, by0 + ny], [(bx0 + nx + tx) / 2, (by0 + ny + ty) / 2, tx, ty], [(tx + bx0 - nx) / 2, (ty + by0 - ny) / 2, bx0 - nx, by0 - ny], [bx0, by0, bx0 + nx, by0 + ny]]); }
  const b = (20 + 50 * Math.sin(ph)) * Math.PI / 180, fold = Math.max(0, Math.cos(ph)) ** 1.5, sb = Math.sin(b), cb = Math.cos(b), k = 1 - .25 * fold;
  for (const s of [1, -1]) {

    const W = (u: number, v: number) => { u *= k; v += fold * 10 * (u / 50) ** 2; return pr(5 - v, -3 - u * sb, s * (3.5 + u * cb)); };
    trace(c, [W(0, -5), [...W(16, -9), ...W(26, -4)], [...W(38, 3), ...W(50, 16)], [...W(36, 9), ...W(24, 7)], [...W(12, 9), ...W(0, 7)], [...W(-1, 1), ...W(0, -5)]]);

    const z = (9 + 4 * flare) * s;
    trace(c, [pp(-10, -1, .5 * s), [...pp(-24, 0, z * .55), ...pp(-38, 5 - 3 * s, z)], [...pp(-24, 5, z * .65), ...pp(-12, 3.5, 3 * s)], [...pp(-11, 1.5, 1.5 * s), ...pp(-10, -1, .5 * s)]]);
  }
  c.fill();
}

const HEAD = `#version 300 es
precision highp float;
in vec2 v;out vec4 o;
uniform vec2 S;uniform float Q,DARK;uniform vec3 B;
uniform sampler2D F;
float h1(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float flock(vec2 p,float l){vec2 u=(p+40.)/(S+80.);if(any(lessThan(u,vec2(0)))||any(greaterThan(u,vec2(1))))return 0.;return textureLod(F,u,l).a;}
`
const QUAD_VERTEX = `#version 300 es
in vec2 a;out vec2 v;void main(){v=a*.5+.5;gl_Position=vec4(a,0.,1.);}`
const BACKDROP = HEAD + `
uniform vec3 BG,INK;
void main(){vec2 p=vec2(v.x,1.-v.y)*S;
 vec3 col=BG;
 float r=length(p-B.xy);col+=mix(vec3(-.03),vec3(.035,.040,.038),DARK)*exp(-max(0.,r-B.z)/90.)*step(B.z*.0,r)*(1.-smoothstep(0.,.5,Q));
 const float P=4.;vec2 c=(floor(p/P)+.5)*P;float a=flock(c,.6),rr=sqrt(a)*P*.5*.98;
 float k=smoothstep(.5,-.5,length(p-c)-rr)*step(.05,a);
 col=mix(col,INK,k*mix(.46,.52,DARK));

 const float G=10.;vec2 gc=(floor(p/G)+.5)*G;float fr=(1.-gc.y/S.y)*.55+.10*h1(floor(p/G));
 float gr=clamp((Q-.16-fr)/.24,0.,1.);float al=1.-smoothstep(-.6,.6,gr*G*.78-length(p-gc))*step(.001,gr);
 al*=1.-smoothstep(.97,1.,Q);
 o=vec4(col*al,al);}`
const POINT_VERTEX = `#version 300 es
precision highp float;
in vec4 a;in vec4 b;
uniform vec2 S;uniform float T,Q,DARK,AGE,DPR;uniform vec3 B;uniform float KIND,WR;
out float al;out float pass_;
float h1(float n){return fract(sin(n*91.345)*47453.5453);}
void main(){
 float sz=0.;vec2 p;pass_=0.;
 if(KIND<.5){
  float y=T*.045,cy=cos(y),sy=sin(y);vec3 s=a.xyz;s=vec3(s.x*cy+s.z*sy,s.y,-s.x*sy+s.z*cy);
  float tx=.32;s=vec3(s.x,s.y*cos(tx)-s.z*sin(tx),s.y*sin(tx)+s.z*cos(tx));

  float wv=sin(s.x*5.+s.y*4.-T*.9)*.5+sin(s.x*-3.+s.z*7.+T*.6)*.5;
  float rad=B.z*(1.+.006*wv);p=B.xy+s.xy*rad;

  float d0=a.w*.5,g=clamp((AGE-d0)/1.15,0.,1.);g=1.-pow(1.-g,3.);
  vec2 sc=vec2((h1(a.w*7.+a.x)-.5)*1.3+.5,1.04+.25*h1(a.w*3.+a.y))*S;p=mix(sc,p,g);
  vec3 L=normalize(vec3(-.50,-.74,.42));float nl=dot(s,L);
  float li=clamp(nl*1.05+.10,0.,1.),edge=smoothstep(0.,.30,s.z);
  float dens=mix(1.16-.96*li,.06+1.05*pow(li,1.5),DARK);
  sz=WR*(.24+1.12*dens)*(1.+.22*wv)*mix(.55,1.,edge);
  al=step(-.02,s.z)*g*mix(.5,1.,edge);

  float k=clamp((Q-.02-.30*a.w)/.62,0.,1.);if(k>0.){float e=k*k*(3.-2.*k);
   float sw=sin(a.w*40.+k*6.+p.x*.01)*S.x*.10;p+=vec2(sw*e+(p.x-B.x)*.5*e,-e*S.y*(1.0+.55*h1(a.w*5.)));sz*=1.+.7*sin(k*3.14);al*=1.-smoothstep(.72,1.,k);}
 }else{
  float g=clamp((AGE-b.x)/.42,0.,1.);g=g*(2.-g);
  float k=clamp((Q-.10-.26*b.z)/.62,0.,1.);k=k*k*k*(k*(k*6.-15.)+10.);
  p=mix(a.xy,a.zw,k);vec2 dv=a.zw-a.xy;p+=vec2(-dv.y,dv.x)*.22*sin(k*3.1416)*(b.z-.5)*2.+vec2(0.,-60.)*sin(k*3.1416)*b.z;
  sz=mix(WR,b.w,k)*g*2.;
  al=g*mix(.94,.80,k)*(1.-smoothstep(.90,1.,Q));
  const float G=10.;float fr=(1.-p.y/S.y)*.55+.05;pass_=smoothstep(0.,.16,Q-.16-fr);
 }
 gl_Position=vec4(p.x/S.x*2.-1.,1.-p.y/S.y*2.,0.,1.);gl_PointSize=max(1.,(sz+1.)*DPR);
 if(al<=.001)gl_Position=vec4(3.);
}`
const POINT_FRAGMENT = `#version 300 es
precision highp float;in float al;in float pass_;uniform vec3 INK,TO;out vec4 o;
void main(){vec2 q=gl_PointCoord-.5;float w=fwidth(q.x);float a=smoothstep(.5,.5-1.6*w,length(q))*al;
 vec3 c=mix(INK,TO,pass_);o=vec4(c*a,a);}`

const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x))
const mix = (a: number, b: number, t: number) => a + (b - a) * t
const ss = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t) }
const rnd = (s: number) => { const x = Math.sin(s * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x) }
const far = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1])
const context2d = (canvas: HTMLCanvasElement, options?: CanvasRenderingContext2DSettings) => {
  const context = canvas.getContext('2d', options)
  if (!context) throw new Error('no 2d canvas')
  return context
}

/** The word as the sign-in page dots it: 160 high, a dot every 5, so each dot can be followed. */
function wordDots(): Point[] {
  const width = 592, height = 160, canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const x = context2d(canvas, { willReadFrequently: true })
  let size = height * 1.08
  x.font = `400 ${size}px ${FAMILY}`
  const measured = x.measureText('gugu').width
  if (measured > width * .98) size *= width * .98 / measured
  x.font = `400 ${size}px ${FAMILY}`
  const m = x.measureText('gugu'), base = height * .514375 + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2
  x.fillText('gugu', (width - m.width) / 2, base)
  const data = x.getImageData(0, 0, width, height).data, gap = 5, out: Point[] = []
  for (let y = gap / 2; y < height; y += gap)
    for (let i = gap / 2; i < width; i += gap)
      if (data[(Math.round(y) * width + Math.round(i)) * 4 + 3]! > 140) out.push([i - width / 2, y - height / 2])
  return out
}

/** `count` points over the outline of the sign-in page's bird (buddy-48.svg, in its 48-unit box). */
function birdOutline(count: number): Point[] {
  const out: Point[] = [], arc = Math.round(count * .47), wave = Math.round(count * .41), eyes = count - arc - wave
  for (let i = 0; i < arc; i++) { const a = (141 + (258 * i / (arc - 1))) * Math.PI / 180; out.push([24 + 14 * Math.cos(a), 22.6 + 14 * Math.sin(a)]) }
  for (let i = 0; i < wave; i++) { const t = i / (wave - 1); out.push([4 + 40 * t, 35.8 - 1.3 * Math.cos(t * 6 * Math.PI)]) }
  for (let i = 0; i < eyes; i++) {
    const r = Math.sqrt(rnd(i + 3)), a = rnd(i + 91) * 6.283
    out.push([(i % 2 ? 18.6 : 29.4) + 1.7 * r * Math.cos(a), 22.6 + 2.9 * r * Math.sin(a)])
  }
  return out
}

interface Flyer { goal: Point; start: Point; bend: Point; delay: number; span: number; phase: number; beat: number; height: number }
interface Program { program: WebGLProgram; uniforms: Map<string, WebGLUniformLocation> }

export class Opening {
  private readonly canvas = document.createElement('canvas')
  private readonly flockCanvas = document.createElement('canvas')
  private readonly flockContext: CanvasRenderingContext2D
  private readonly gl: WebGL2RenderingContext
  private readonly W: number
  private readonly H: number
  /** The ball: centre and radius. */
  private readonly ball: [number, number, number]
  /** Dot letters relative to the sign-in page's letter size. */
  private readonly scale: number
  private dpr: number
  private Q = 0
  private entering: { from: number; at: number; duration: number } | null = null
  private dead = false
  private drawn = false
  private raf = 0
  private startedAt = 0
  private last = 0
  private frames: number[] = []
  private flyers: Flyer[] = []
  private dotCount = 0
  private backdrop!: Program
  private points!: Program
  private texture!: WebGLTexture
  private quad!: WebGLBuffer
  private ballBuffer!: WebGLBuffer
  private dotPath!: WebGLBuffer
  private dotTiming!: WebGLBuffer

  constructor(host: HTMLElement, private readonly options: OpeningOptions) {
    this.W = options.width
    this.H = options.height
    this.dpr = clamp(options.dpr, 1, 2)
    this.ball = [this.W / 2, this.H * .70 + this.W * .64, this.W * .64]
    this.scale = this.W * .80 / 384
    const gl = this.canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: 'high-performance' })
    if (!gl) throw new Error('no WebGL2')
    this.gl = gl
    this.flockCanvas.width = Math.ceil((this.W + 80) * .25)
    this.flockCanvas.height = Math.ceil((this.H + 80) * .25)
    this.flockContext = context2d(this.flockCanvas)
    this.setUp()
    this.resize()
    host.prepend(this.canvas)
    this.canvas.addEventListener('webglcontextlost', this.lost)
  }

  start(): void {
    this.startedAt = performance.now()
    if (!this.options.reduced) { this.raf = requestAnimationFrame(this.tick); return }
    this.render(60, 99)
  }

  /** The ball scatters and the word gathers into the bird; the sign-in page shows through. */
  enter(): void {
    if (this.entering || this.dead) return
    if (this.options.reduced) { this.finish(); return }
    this.entering = { from: this.Q, at: performance.now(), duration: ENTER_MS * (1 - .45 * this.Q) }
  }

  stop(fadeMs = 0): void {
    if (this.dead) return
    this.dead = true
    cancelAnimationFrame(this.raf)
    this.canvas.removeEventListener('webglcontextlost', this.lost)
    this.canvas.style.transition = `opacity ${fadeMs}ms`
    if (fadeMs) this.canvas.style.opacity = '0'
    window.setTimeout(() => {
      this.canvas.remove()
      this.gl.getExtension('WEBGL_lose_context')?.loseContext()
    }, fadeMs + 20)
  }

  private finish(): void {
    this.options.onDone()
    this.stop(this.options.reduced ? 220 : 0)
  }

  private readonly lost = () => this.options.onError(new Error('WebGL context lost'))

  private readonly tick = (now: number) => {
    if (this.dead) return
    try {
      this.raf = requestAnimationFrame(this.tick)
      if (document.hidden) return
      this.adapt(now)
      if (this.entering) {
        const { from, at, duration } = this.entering
        const k = clamp((now - at) / duration)
        this.Q = mix(from, 1, k < .5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2)
        if (k >= 1) { this.finish(); return }
      }
      const seconds = (now - this.startedAt) / 1000
      this.render(seconds + 40, seconds)
    } catch (error) {
      this.stop()
      this.options.onError(error)
    }
  }

  /** A phone that cannot keep up draws fewer pixels. */
  private adapt(now: number): void {
    if (this.last) this.frames.push(now - this.last)
    this.last = now
    if (this.frames.length < 50) return
    const median = [...this.frames].sort((a, b) => a - b)[25]!
    this.frames = []
    if (median > 26 && this.dpr > 1) { this.dpr = Math.max(1, this.dpr * .72); this.resize() }
  }

  private resize(): void {
    this.canvas.width = Math.round(this.W * this.dpr)
    this.canvas.height = Math.round(this.H * this.dpr)
  }

  private program(vertex: string, fragment: string): Program {
    const gl = this.gl, program = gl.createProgram()!
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(type)!
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`shader: ${gl.getShaderInfoLog(shader)}`)
      gl.attachShader(program, shader)
    }
    gl.bindAttribLocation(program, 0, 'a')
    gl.bindAttribLocation(program, 1, 'b')
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`program: ${gl.getProgramInfoLog(program)}`)
    const uniforms = new Map<string, WebGLUniformLocation>()
    for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
      const { name } = gl.getActiveUniform(program, i)!
      uniforms.set(name, gl.getUniformLocation(program, name)!)
    }
    return { program, uniforms }
  }

  private buffer(data: Float32Array): WebGLBuffer {
    const gl = this.gl, buffer = gl.createBuffer()!
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW)
    return buffer
  }

  private setUp(): void {
    const gl = this.gl, W = this.W, H = this.H, dots = wordDots(), center: Point = [W / 2, H * .37]
    if (!dots.length) throw new Error('the dot letters came out empty')
    this.quad = this.buffer(new Float32Array([-1, -1, 3, -1, -1, 3]))
    this.texture = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, this.texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    this.backdrop = this.program(QUAD_VERTEX, BACKDROP)
    this.points = this.program(POINT_VERTEX, POINT_FRAGMENT)

    // One landing spot per swallow, spread evenly over the letters (farthest point sampling).
    const pick = [dots[(dots.length * .37) | 0]!], distance = dots.map(() => 1e9)
    while (pick.length < BIRDS) {
      const p = pick[pick.length - 1]!
      let best = 0, bestDistance = -1
      dots.forEach((d, i) => {
        const q = (d[0] - p[0]) ** 2 + (d[1] - p[1]) ** 2
        if (q < distance[i]!) distance[i] = q
        if (distance[i]! > bestDistance) { bestDistance = distance[i]!; best = i }
      })
      pick.push(dots[best]!)
    }
    const [, ballY, ballR] = this.ball
    this.flyers = pick.map((p, i) => {
      const r = (j: number) => rnd(i * 7.3 + j)
      const start: Point = [W * (.5 + (r(2) - .5) * .9), ballY - ballR * .93 + r(3) * H * .10]
      return {
        goal: [center[0] + p[0] * this.scale, center[1] + p[1] * this.scale], start,
        bend: [mix(start[0], W * r(4), .8), H * (-.02 + .2 * r(5))],
        delay: .75 + r(6), span: 1.9 + r(7) * .9, phase: r(8) * 6.28, beat: .85 + .3 * r(9), height: r(10),
      }
    })
    // A dot appears when the nearest swallow has landed close to it.
    const appears = dots.map(d => Math.min(9, ...this.flyers.map((flyer, i) => flyer.delay + flyer.span - .12 + far(d, pick[i]!) * this.scale / 150)))

    const ball = new Float32Array(BALL_POINTS * 4)
    for (let i = 0; i < BALL_POINTS; i++) {
      const y = -1 + 1.34 * (i + .5) / BALL_POINTS, r = Math.sqrt(1 - y * y), f = i * 2.39996323
      ball.set([Math.cos(f) * r, y, Math.sin(f) * r, rnd(i * .731)], i * 4)
    }
    this.ballBuffer = this.buffer(ball)

    // The leftmost dots of the word take the leftmost points of the bird, so their paths do not cross.
    const outline = birdOutline(dots.length), byX = (points: Point[]) => points.map((_, i) => i).sort((a, b) => points[a]![0] - points[b]![0])
    const target: Point[] = [], outlineOrder = byX(outline)
    byX(dots).forEach((dot, i) => { target[dot] = outline[outlineOrder[i]!]! })
    const { left, top, width } = this.options.landing, unit = width / 48
    const path = new Float32Array(dots.length * 4), timing = new Float32Array(dots.length * 4)
    dots.forEach((d, i) => {
      path.set([center[0] + d[0] * this.scale, center[1] + d[1] * this.scale, left + target[i]![0] * unit, top + target[i]![1] * unit], i * 4)
      timing.set([appears[i]!, 1, rnd(i * 1.7), .72 * unit], i * 4)
    })
    this.dotCount = dots.length
    this.dotPath = this.buffer(path)
    this.dotTiming = this.buffer(timing)
  }

  private swallow(x: number, y: number, vx: number, vy: number, flap: number, glide: number, height: number, show: number): void {
    const c = this.flockContext, speed = Math.hypot(vx, vy) || 1
    const yaw = Math.acos(clamp(vx / speed * 1.35, -1, 1)), pitch = Math.atan2(-vy, Math.max(Math.abs(vx), .35 * speed))
    const size = .66 * .25 * (.82 + .5 * height) * (.3 + .7 * show)
    c.save()
    c.translate((x + 40) * .25, (y + 40) * .25)
    c.scale(size, size)
    c.globalAlpha = 1 - .45 * height
    bird(c, glide > .5 ? Math.PI : flap, 1 - show, yaw, pitch, 0)
    c.restore()
  }

  /** The swallows are drawn small on a 2D canvas that the shaders read as their density. */
  private flock(time: number, age: number): void {
    const c = this.flockContext, W = this.W, H = this.H, Q = this.Q
    c.clearRect(0, 0, this.flockCanvas.width, this.flockCanvas.height)
    for (const b of this.flyers) {
      const at = (u: number): Point => {
        const e = 1 - Math.pow(1 - u, 1.9), k = 1 - e, sway = k * 26
        return [
          k * k * b.start[0] + 2 * k * e * b.bend[0] + e * e * b.goal[0] + Math.sin(u * 9 + b.phase) * sway,
          k * k * b.start[1] + 2 * k * e * b.bend[1] + e * e * b.goal[1] + Math.cos(u * 7 + b.phase * 2) * sway,
        ]
      }
      const u = (age - b.delay) / b.span
      if (u > 0 && u < 1) {
        const p = at(u), q = at(Math.min(1, u + .01)), d = far(p, b.goal)
        this.swallow(p[0], p[1], q[0] - p[0], q[1] - p[1], age * 8.5 * b.beat + b.phase, d < 50 ? 1 : 0, b.height * Math.min(1, d / 200), Math.min(1, d / 110) * Math.min(1, u * 5))
      }
      // On the way in, the ones that landed take off again.
      const l = clamp((Q - .04 - .2 * b.height) / .7)
      if (l > 0 && age > 1) {
        const a = -Math.PI / 2 + (b.beat - 1) * 5 + (b.goal[0] - W / 2) / W * 1.6, reach = H * 1.25 * l * l
        this.swallow(b.goal[0] + Math.cos(a + l * .5) * reach, b.goal[1] + Math.sin(a) * reach, Math.cos(a + l * .5), Math.sin(a), l * 26 + b.phase, 0, b.height, Math.min(1, l * 3.5))
      }
    }
    // Three that are always there, crossing slowly: a few beats, then a glide.
    const fade = ss(.4, 2.2, age)
    for (let i = 0; i < 3 && fade > 0; i++) {
      const r = (j: number) => rnd(i * 13.7 + j + 3), dir = r(1) < .5 ? -1 : 1, period = 15 * (1 + .5 * r(2)), span = W + 240
      const at = (t: number): Point => {
        const u = (((t / period + r(3)) % 1) + 1) % 1, x = -120 + u * span
        return [dir > 0 ? x : W - x, H * (.05 + .56 * r(4)) + Math.sin(u * 6.283 * (1 + r(5)) + r(6) * 6) * H * .055 + (Q * -H * .3) * r(7)]
      }
      const p = at(time), q = at(time + .05), cycle = (time * .5 + r(8) * 9) % 3
      this.swallow(p[0], p[1] - (1 - fade) * 30, q[0] - p[0], q[1] - p[1], time * 7.2 * (.85 + .3 * r(9)) + r(8) * 6, cycle > 1.55 ? 1 : 0, r(10), fade)
    }
    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D, this.texture)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.flockCanvas)
    gl.generateMipmap(gl.TEXTURE_2D)
  }

  private use({ program, uniforms }: Program, time: number, age: number) {
    const gl = this.gl, dark = this.options.dark
    gl.useProgram(program)
    const set = (name: string, ...v: number[]) => {
      const at = uniforms.get(name)
      if (!at) return
      if (v.length === 1) gl.uniform1f(at, v[0]!)
      else if (v.length === 2) gl.uniform2f(at, v[0]!, v[1]!)
      else gl.uniform3f(at, v[0]!, v[1]!, v[2]!)
    }
    const [x, y, r] = this.ball, ink = dark ? .98 : .039
    set('S', this.W, this.H)
    set('T', time)
    set('Q', this.Q)
    set('DARK', dark ? 1 : 0)
    set('AGE', age)
    set('DPR', this.dpr)
    set('B', x, y - this.Q * this.H * .05, r * (1 + .05 * this.Q))
    set('BG', ...this.options.ground)
    set('INK', ink, ink, ink)
    set('TO', ink, ink, ink)
    const sampler = uniforms.get('F')
    if (sampler) gl.uniform1i(sampler, 0)
    return set
  }

  private attribute(index: number, buffer: WebGLBuffer, size: number): void {
    const gl = this.gl
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.enableVertexAttribArray(index)
    gl.vertexAttribPointer(index, size, gl.FLOAT, false, 0, 0)
  }

  private render(time: number, age: number): void {
    const gl = this.gl
    this.flock(time, age)
    gl.viewport(0, 0, this.canvas.width, this.canvas.height)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.disable(gl.BLEND)
    this.use(this.backdrop, time, age)
    gl.disableVertexAttribArray(1)
    this.attribute(0, this.quad, 2)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    const set = this.use(this.points, time, age)
    const point = 2.9 * this.W / 390
    set('KIND', 0)
    set('WR', point)
    this.attribute(0, this.ballBuffer, 4)
    gl.vertexAttrib4f(1, 0, 0, 0, 0)
    gl.drawArrays(gl.POINTS, 0, BALL_POINTS)
    set('KIND', 1)
    set('WR', 5 * this.scale * .31)
    this.attribute(0, this.dotPath, 4)
    this.attribute(1, this.dotTiming, 4)
    gl.drawArrays(gl.POINTS, 0, this.dotCount)
    if (!this.drawn) { this.drawn = true; this.options.onDrawn() }
  }
}
