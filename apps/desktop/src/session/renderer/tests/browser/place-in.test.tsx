/**
 * @@@placed-surface — a host put in another box keeps what is in it: its scroll, its frames.
 */
import { createPortal, flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished } from 'vitest';
import { placeIn, surfaceHost, SurfaceBox } from '@renderer/lib/layout/place-in';
import { RETAINED_SURFACE_HIDDEN_STYLE, SurfaceShown } from '@/lib/retainedSurface';
import { ANIMATION_WINDOW_SEEN_EVENT, holdAnimations, stopAnimationsOffscreen } from '@gugu/session-shared/animation-visibility';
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

const windowSeen = (detail: boolean) => window.dispatchEvent(new CustomEvent(ANIMATION_WINDOW_SEEN_EVENT, { detail }));

async function runningPage(watchViewport = true) {
  const area = document.createElement('div');
  document.body.append(area);
  const root = createRoot(area);
  const host = surfaceHost('contents');
  const park = { current: area };
  const show = (where: 'block' | 'hidden-block' | 'park' | 'peek', height = 150) => flushSync(() => root.render(<>
    <SurfaceShown shown={where === 'block'}>
      <SurfaceBox host={where === 'block' || where === 'hidden-block' ? host : null} park={park} />
    </SurfaceShown>
    {createPortal(<div style={where === 'park' || where === 'hidden-block' ? RETAINED_SURFACE_HIDDEN_STYLE : undefined}>
      <div style={{ height, overflow: 'auto' }}>
        <div style={{ height: 80 }} />
        <span className="gg-running-glyph"><span className="gg-running-glyph__strip" /></span>
      </div>
    </div>, host)}
  </>));
  show('block');
  const glyph = host.querySelector<HTMLElement>('.gg-running-glyph')!;
  const unwatch = watchViewport && stopAnimationsOffscreen(glyph);
  let intersects = false;
  const observer = new IntersectionObserver(([entry]) => { intersects = !!entry?.isIntersecting; });
  observer.observe(glyph);
  onTestFinished(() => {
    observer.disconnect();
    if (unwatch) unwatch();
    root.unmount();
    area.remove();
    windowSeen(true);
  });
  const running = () => glyph.getAnimations({ subtree: true }).find(a => a.playState === 'running' && a.playbackRate === 1);
  await until('the glyph is visible and running', () => intersects && !!running());
  const animation = running()!;
  await animation.ready;
  const initialTime = Number(animation.currentTime);
  await until('the original clock has advanced', () => Number(animation.currentTime) > initialTime);
  const left = () => until('the glyph leaves the viewport', () => !intersects);
  const turns = () => until('the visible glyph turns again', () => intersects && !!running());
  return { host, area, glyph, animation, show, left, turns };
}

// Track the original clock. Querying the hidden element's animations would force pending style and hide the bug.
async function elapsed(animation: Animation) {
  const start = Number(animation.currentTime);
  for (let i = 0; i < 12; ++i) await new Promise(requestAnimationFrame);
  return animation.playState === 'idle' ? 0 : Number(animation.currentTime) - start;
}

it('stops the glyph before parking and turns again on immediate and delayed return', async () => {
  const { host, area, glyph, animation, show, left, turns } = await runningPage();
  show('park');
  expect(animation.playbackRate).toBe(0);
  expect(host.parentElement).toBe(area);
  show('block');
  await turns();
  show('park');
  await left();
  expect(glyph.hasAttribute('data-animation-off')).toBe(false);
  expect(animation.playbackRate).toBe(0);
  show('block');
  await turns();
});

it('keeps a glyph outside a smaller viewport stopped until it scrolls back into view', async () => {
  const { glyph, animation, show, left, turns } = await runningPage();
  show('park');
  await left();
  show('park', 30);
  show('block', 30);
  expect(await elapsed(animation)).toBe(0);
  expect(glyph.hasAttribute('data-animation-off')).toBe(true);
  glyph.parentElement!.scrollTop = 80;
  await turns();
});

it('keeps a CSS loop stopped when its page returns to a window that is still hidden', async () => {
  const { animation, show, left, turns } = await runningPage(false);
  show('park');
  await left();
  windowSeen(false);
  show('block');
  expect({ rate: animation.playbackRate, advance: await elapsed(animation) }).toEqual({ rate: 0, advance: 0 });
  windowSeen(true);
  await turns();
});

it('keeps a loop stopped after closing a peek into a still hidden screen block', async () => {
  const { host, animation, show, left, turns } = await runningPage(false);
  show('park');
  await left();
  // A peek displays the same host in the park and releases it when the peek closes (RetainedSessionPage).
  show('peek');
  holdAnimations(host, false);
  await turns();
  holdAnimations(host, true);
  show('hidden-block');
  expect(await elapsed(animation)).toBe(0);
  show('block');
  await turns();
});
