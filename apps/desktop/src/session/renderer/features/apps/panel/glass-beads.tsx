import { useEffect, useRef, type ReactNode } from 'react';
import { X } from '@/lib/icons';
import { usePrefersReducedMotion } from '@/hooks/usePrefersReducedMotion';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { log } from '@renderer/utils/logger';

/** `colors`: the bead's shaded and lit side. */
export type Bead = { key: string; label: string; colors: readonly [string, string]; face: ReactNode };
export const MAX_BEADS = 8;

/**
 * @@@glass-beads - each material is a glass bead; `melted` runs them into one. The beads are one field's level surface
 * (metaballs), so they really join, and a point's colour is the nearest beads' mixed. The canvas draws the glass; faces
 * and names are ordinary elements moved with their beads. Frames are drawn only while something moves. Without WebGL the
 * beads are flat discs and stay apart.
 */
export function GlassBeads({ beads, melted, onRemove }: { beads: readonly Bead[]; melted: boolean; onRemove: (key: string) => void }) {
  const { translate } = useSessionMessages();
  const still = usePrefersReducedMotion();
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const now = useRef({ beads, melted, still });
  now.current = { beads, melted, still };
  const motion = useRef<ReturnType<typeof animate>>(undefined);
  useEffect(() => {
    const started = motion.current = animate(stage.current!, canvas.current!, () => now.current);
    return started.stop;
  }, []);
  const keys = beads.map((bead) => bead.key).join();
  useEffect(() => motion.current?.wake(), [keys, melted, still]);
  return (
    <div ref={stage} className="mk-beads" data-melted={melted || undefined} data-testid="expert-forge-beads">
      <canvas ref={canvas} aria-hidden />
      {beads.map((bead) => (
        <div key={bead.key} className="mk-bead" data-bead={bead.key}>
          <div className="mk-bead-face">{bead.face}</div>
          <div className="mk-bead-label">
            <span className="truncate">{bead.label}</span>
            <button type="button" aria-label={translate('forge.remove', { name: bead.label })} onClick={() => onRemove(bead.key)}>
              <X className="size-3" aria-hidden />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

type Spot = { x: number; y: number; r: number };

/** Each bead's place at rest: one row where they fit, else two, alternately a little higher and lower. */
function places(count: number, width: number, height: number): { x: number; y: number; r: number }[] {
  const perRow = width < 520 ? (count === 4 ? 2 : count < 7 ? 3 : 4) : count > 6 ? 4 : 6;
  const rows = Math.ceil(count / perRow);
  const r = Math.min(46, width / perRow / 2.5, height / rows / 3.2);
  return Array.from({ length: count }, (_, index) => {
    const row = Math.floor(index / perRow);
    const inRow = Math.min(perRow, count - row * perRow);
    const column = index - row * perRow;
    return {
      x: width / 2 + (column - (inRow - 1) / 2) * Math.min(width / inRow, r * 3.1),
      y: height / 2 - 12 + (row - (rows - 1) / 2) * r * 3 + (column % 2 ? 7 : -7),
      r,
    };
  });
}

function animate(stage: HTMLElement, canvas: HTMLCanvasElement, current: () => { beads: readonly Bead[]; melted: boolean; still: boolean }): { wake: () => void; stop: () => void } {
  const paint = glassPainter(canvas);
  stage.toggleAttribute('data-flat', !paint);
  const spots = new Map<string, Spot>();
  let melt = 0;
  let last = 0;
  let frameMs = 16;
  let sharpness = 1;
  let request = 0;

  function frame(time: number) {
    request = 0;
    const gap = Math.min(50, time - last);
    last = time;
    const width = stage.clientWidth, height = stage.clientHeight;
    if (!width) return;
    // A machine without a graphics card: draw fewer pixels, keep the motion.
    frameMs += (gap - frameMs) * 0.15;
    if (frameMs > 45 && sharpness > 0.5) { sharpness = Math.max(0.5, sharpness * 0.7); frameMs = 20; }
    const { beads, still } = current();
    const melted = !!paint && current().melted;
    const toward = (rate: number) => still ? 1 : 1 - Math.exp(-gap / 1000 * rate);
    melt = melted ? melt + (1 - melt) * toward(1.9) : 0;
    let moving = melted && melt < 0.999;
    const rest = places(beads.length, width, height);
    const whole = Math.min(84, height * 0.36);
    for (const key of spots.keys()) if (!beads.some((bead) => bead.key === key)) spots.delete(key);
    const drawn = beads.map((bead, index) => {
      const at = rest[index]!;
      // They circle as they run together and are one ball at the end.
      const angle = index / beads.length * Math.PI * 2 + melt * 4;
      const orbit = Math.sin(melt * Math.PI) * 46 + whole * 0.12 * melt;
      const x = at.x * (1 - melt) + width / 2 * melt + Math.cos(angle) * orbit;
      const y = at.y * (1 - melt) + height / 2 * melt + Math.sin(angle) * orbit;
      const r = at.r * (1 - melt) + whole / Math.pow(beads.length, 0.25) * 0.93 * melt;
      let spot = spots.get(bead.key);
      if (!spot) spots.set(bead.key, spot = { x, y: y - 60, r: 0 });
      const follow = toward(4 + melt * 8);
      spot.x += (x - spot.x) * follow; spot.y += (y - spot.y) * follow; spot.r += (r - spot.r) * follow;
      if (Math.abs(x - spot.x) + Math.abs(y - spot.y) + Math.abs(r - spot.r) > 0.1) moving = true;
      const element = stage.querySelector<HTMLElement>(`[data-bead="${CSS.escape(bead.key)}"]`);
      if (element) {
        element.style.transform = `translate(${spot.x}px, ${spot.y}px)`;
        element.style.setProperty('--bead', `${spot.r * 1.86}px`);
        element.style.setProperty('--bead-face', String(Math.max(0, 1 - melt * 2.4)));
        element.style.setProperty('--bead-color', bead.colors[0]);
      }
      return { ...spot, colors: bead.colors };
    });
    paint?.(drawn, width, height, Math.min(2, devicePixelRatio || 1) * sharpness);
    if (moving) request = requestAnimationFrame(frame);
  }
  const wake = () => {
    if (request) return;
    last = performance.now();
    request = requestAnimationFrame(frame);
  };
  const resized = new ResizeObserver(wake);
  resized.observe(stage);
  return { wake, stop: () => { resized.disconnect(); cancelAnimationFrame(request); } };
}

const VERTEX = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';
// B: centre and radius; D and L: shaded and lit colour; S: device pixels per CSS pixel.
const FRAGMENT = `precision highp float;
uniform vec2 R;uniform vec3 B[${MAX_BEADS}];uniform vec3 D[${MAX_BEADS}];uniform vec3 L[${MAX_BEADS}];uniform float S;
void main(){
  vec2 p=vec2(gl_FragCoord.x,R.y-gl_FragCoord.y);
  float field=0.,shade=0.,weight=0.;vec2 slope=vec2(0.);vec3 lit=vec3(0.),dark=vec3(0.);
  for(int i=0;i<${MAX_BEADS};i++){
    float r=B[i].z;if(r<.5)continue;
    vec2 v=p-B[i].xy;float d=dot(v,v);
    float q=r*r/(d+1.);q*=q;field+=q;slope+=q*v/(d+1.)*r;
    float e=r*r/(d+r*r*.5);e*=e;weight+=e;lit+=e*L[i];dark+=e*D[i];
    vec2 w=v-vec2(0.,r*.5);w.y*=1.5;float k=r*r/(dot(w,w)+1.);shade+=k*k;
  }
  if(field<1e-6){gl_FragColor=vec4(0.);return;}
  lit/=weight;dark/=weight;
  float s=pow(field,-.25),edge=.02/S,inside=1.-smoothstep(1.-edge,1.+edge,s);
  float shadow=smoothstep(.12,1.4,shade)*.13*(1.-inside);
  vec3 color=vec3(0.);
  if(s<1.05){
    float ss=min(s,1.),z=sqrt(max(0.,1.-ss*ss));
    vec2 dir=length(slope)>1e-5?normalize(slope):vec2(0.);
    vec3 n=vec3(dir*ss,z),light=normalize(vec3(-.45,-.75,.7));
    color=mix(dark,lit,smoothstep(.12,.8,dot(n,light)*.5+.5));
    color+=lit*.3*smoothstep(.2,1.,n.y)*(1.-z);
    color=mix(color,vec3(1.),pow(1.-z,3.)*.42);
    color+=pow(max(dot(n,normalize(light+vec3(0.,0.,1.))),0.),70.)*.75;
  }
  gl_FragColor=vec4(color*inside,inside+shadow);
}`;

type Painter = (beads: { x: number; y: number; r: number; colors: readonly [string, string] }[], width: number, height: number, scale: number) => void;

function glassPainter(canvas: HTMLCanvasElement): Painter | null {
  const gl = canvas.getContext('webgl', { premultipliedAlpha: true, antialias: false });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    log.error('[glass-beads] the glass did not compile; the beads are flat', { error: gl.getProgramInfoLog(program) });
    return null;
  }
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const corner = gl.getAttribLocation(program, 'a');
  gl.enableVertexAttribArray(corner);
  gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
  const at = (name: string) => gl.getUniformLocation(program, name);
  const uniforms = { size: at('R'), beads: at('B'), dark: at('D'), lit: at('L'), scale: at('S') };
  const rgb = (hex: string) => [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16) / 255);
  return (beads, width, height, scale) => {
    const w = Math.round(width * scale), h = Math.round(height * scale);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const spots = new Float32Array(MAX_BEADS * 3), dark = new Float32Array(MAX_BEADS * 3), lit = new Float32Array(MAX_BEADS * 3);
    beads.forEach((bead, index) => {
      spots.set([bead.x * scale, bead.y * scale, bead.r * scale], index * 3);
      dark.set(rgb(bead.colors[0]), index * 3);
      lit.set(rgb(bead.colors[1]), index * 3);
    });
    gl.uniform2f(uniforms.size, w, h);
    gl.uniform3fv(uniforms.beads, spots);
    gl.uniform3fv(uniforms.dark, dark);
    gl.uniform3fv(uniforms.lit, lit);
    gl.uniform1f(uniforms.scale, scale);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
}
