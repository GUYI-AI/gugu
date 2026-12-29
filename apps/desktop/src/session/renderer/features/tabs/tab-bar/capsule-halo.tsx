import { useEffect, useRef } from 'react';
import './capsule-halo.css';

/** Set on this device once any conversation capsule was pressed: from then on the halo has nothing to teach. */
const PRESSED_KEY = 'gugu.capsuleHalo.pressed.v1';
const FIRST_AFTER_MS = 1000;
const EVERY_MS = 20_000;
const SWEEP: KeyframeAnimationOptions = { duration: 1900, easing: 'cubic-bezier(.45,.05,.35,1)', fill: 'both' };

/**
 * Now and then one light runs round the capsule, for people who never found out that it can be pressed. It goes inside the
 * capsule (a positioned box) and listens there for the press. Between two rounds it has no children, so nothing animates.
 */
export function CapsuleHalo() {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const host = ref.current;
    const capsule = host?.parentElement;
    if (!host || !capsule || pressed() || typeof IntersectionObserver === 'undefined') return;
    let timer: number | undefined;
    const rest = () => { window.clearTimeout(timer); host.replaceChildren(); };
    const round = () => {
      if (pressed()) return;
      timer = window.setTimeout(round, EVERY_MS);
      if (document.visibilityState === 'visible' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) sweep(host);
    };
    // A conversation is entered when its capsule comes on screen, also one whose pane was kept mounted.
    const seen = new IntersectionObserver((entries) => {
      rest();
      if (entries.at(-1)?.isIntersecting) timer = window.setTimeout(round, FIRST_AFTER_MS);
    });
    const press = () => { remember(); seen.disconnect(); rest(); };
    seen.observe(capsule);
    capsule.addEventListener('click', press, true);
    return () => { seen.disconnect(); rest(); capsule.removeEventListener('click', press, true); };
  }, []);
  return <span ref={ref} aria-hidden className="gg-capsule-halo" />;
}

/** One round: a soft ring outside the capsule and a thin one on its edge, the same beam turning inside both. */
function sweep(host: HTMLElement): void {
  const size = host.offsetHeight * 1.7;
  const stretch = `scaleX(${(host.offsetWidth * 1.3) / size})`;
  host.style.setProperty('--beam', `${size}px`);
  host.replaceChildren(...(['glow', 'edge'] as const).map((kind) => {
    const layer = document.createElement('span');
    layer.dataset.halo = kind;
    const beam = layer.appendChild(document.createElement('i')).appendChild(document.createElement('b'));
    const round = beam.animate([
      { transform: `${stretch} rotate(-90deg)`, opacity: 0 },
      { opacity: 1, offset: 0.12 },
      { opacity: 1, offset: 0.78 },
      { transform: `${stretch} rotate(360deg)`, opacity: 0 },
    ], SWEEP);
    round.onfinish = () => host.replaceChildren();
    return layer;
  }));
}

function pressed(): boolean {
  try { return localStorage.getItem(PRESSED_KEY) !== null; } catch { return true; }
}

function remember(): void {
  try { localStorage.setItem(PRESSED_KEY, '1'); } catch { /* without storage pressed() already says yes */ }
}
