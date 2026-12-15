/**
 * @@@placed-surface — a host put in another box keeps what is in it: its scroll, its frames.
 */
import { createPortal, flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { placeIn, surfaceHost, SurfaceBox } from '@renderer/lib/layout/place-in';
import { RETAINED_SURFACE_HIDDEN_STYLE } from '@/lib/retainedSurface';
import { stopAnimationsOffscreen } from '@gugu/session-shared/animation-visibility';
import { until } from '../../../../../../../tests/support/awaitCondition';
import '@gugu/session-shared/animation-visibility.css';
import '@gugu/session-shared/running-glyph.css';

it('a host moved from one box to another keeps its scroll position and does not reload its frame', async () => {
  const [a, b] = [document.createElement('div'), document.createElement('div')];
  document.body.append(a, b);
  const host = surfaceHost('');
  host.innerHTML = '<div data-list style="height:100px;overflow:auto"><div style="height:2000px"></div></div><iframe srcdoc="<p>frame</p>"></iframe>';
  placeIn(host, a);
  const list = host.querySelector<HTMLElement>('[data-list]')!;
  const frame = host.querySelector('iframe')!;
  await new Promise((resolve) => frame.addEventListener('load', resolve, { once: true }));
  let loads = 0;
  frame.addEventListener('load', () => { loads += 1; });
  list.scrollTop = 700;
  placeIn(host, b);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(host.parentElement).toBe(b);
  expect(list.scrollTop).toBe(700);
  expect(loads).toBe(0);
  a.remove(); b.remove();
});

it('stops a running glyph before parking its page and turns it again on return', async () => {
  const area = document.createElement('div');
  document.body.append(area);
  const root = createRoot(area);
  const host = surfaceHost('contents');
  const park = { current: area };
  const show = (shown: boolean) => flushSync(() => root.render(<>
    <SurfaceBox host={shown ? host : null} park={park} />
    {createPortal(<div style={shown ? undefined : RETAINED_SURFACE_HIDDEN_STYLE}>
      <span className="gg-running-glyph"><span className="gg-running-glyph__strip" /></span>
    </div>, host)}
  </>));
  show(true);
  const glyph = host.querySelector<HTMLElement>('.gg-running-glyph')!;
  const unwatch = stopAnimationsOffscreen(glyph);
  const running = () => glyph.getAnimations({ subtree: true }).find(a => a.playState === 'running' && a.playbackRate === 1);
  try {
    await until('the glyph is running', () => !!running());
    const animation = running()!;
    show(false);
    // Reading the hidden element's animations would itself apply pending styles and hide the bug.
    expect(animation.playbackRate).toBe(0);
    expect(host.parentElement).toBe(area);
    show(true);
    await until('the same glyph runs on immediate return', () => !!running());
    const hidden = new Promise<void>((resolve) => {
      const observer = new IntersectionObserver(([entry]) => {
        if (entry && !entry.isIntersecting) { observer.disconnect(); resolve(); }
      });
      observer.observe(glyph);
    });
    show(false);
    await hidden;
    expect(glyph.hasAttribute('data-animation-off')).toBe(false);
    expect(animation.playbackRate).toBe(0);
    show(true);
    await until('the glyph runs after a longer absence', () => !!running());
  } finally {
    unwatch();
    root.unmount();
    area.remove();
  }
});
